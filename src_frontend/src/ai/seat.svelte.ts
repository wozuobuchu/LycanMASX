import { untrack } from 'svelte';
import { Session } from '../ui/session.svelte';
import { actionKey, allowed } from '../protocol/actions.ts';
import { storedIdentity } from '../protocol/servers.ts';
import { compareSeq, type Action, type Fields, type Pair } from '../protocol/messages.ts';
import { MIN_SPEECH_RECOVERY_MS, providers } from './providers.ts';
import { modelConfig, type Profile } from './profiles.ts';
import { campaignEvidence, type HistoryEntry, type PriorChoice } from '../storage/recordings.ts';
import { actionsFor, decisionBasis, evidenceWaters, historyAtDecision, moveArgs, observation, recallPage, relevantChat, turnScope, type RecallCursor, type Waters } from './turn.ts';
import { refreshMoveDeadlines, requestMove } from './scheduler.ts';

const MIN_BALLOT_TIME_MS = 5000;
const MAX_BALLOT_RESERVE_MS = 20000;
const FINAL_MOVE_RESERVE_MS = 5000;
const MAX_WINDOW_CALLS = 20;

function hasSpoken(pair: Pair, rows: HistoryEntry[]) {
    return rows.some(r => r.event.event === 'chat' && r.event.channel === 'game' &&
        r.event.sender === pair.self.user_id && r.event.window_id === pair.room.window_id);
}

export class HostedSeat {
    readonly session: Session;
    profile: Profile;
    blocked = $state<'room'|'model'|null>(null);
    busy = $state(false);
    status = $state('待机');
    calls = $state(0);
    private targetRoom: string | null = null;
    private scope = '';
    private controller?: AbortController;
    private pendingOptions?: Action[];
    private consumed = new Set<string>();
    private submittedSkills = new Map<string,Fields>();
    private invalidOptions = new Map<string,number>();
    private unconfirmed?: {key:string; remember:()=>void};
    private lastInput = '';
    private failures = 0;
    private lastReceipt: Session['actionStatus'] = null;
    private configurationFailures = 0;
    private speechRecovery: 'none' | 'pending' | 'used' = 'none';
    private feedback = '';
    private search = '';
    private before?: RecallCursor;
    private recallClosed = false;
    private chatCount = new Map<string,number>();
    private memoryScope = '';
    private night = -1;
    private reviewed: Waters = {};
    private notes?: PriorChoice[];
    private consulted = '';
    private consultUntil = 0;
    private discussionDeadline = 0;
    private pendingDiscussionUntil?: number;
    private reconsidered = 0;
    private consultationTimer?: ReturnType<typeof setTimeout>;
    private attempts = 0;
    private wakeTimer?: ReturnType<typeof setTimeout>;
    private wakeAfter = 0;
    private disposeEffect: () => void;

    constructor(profile: Profile, onLeft: () => void) {
        this.profile = $state.raw(profile);
        this.session = new Session(() => {}, profile.id);
        this.disposeEffect = $effect.root(() => {
            let entered = false;
            $effect(() => {
                const s = this.session;
                if (s.bound !== null) entered = true;
                // A disconnect also clears bound. Only an online, confirmed lobby ends the seat.
                else if (entered && s.online && !s.pendingRoom && !this.busy) untrack(onLeft);
            });
            $effect(() => {
                // Only input changes reschedule the seat; status rendering is independent.
                const {pair,online,history,actionStatus,deadline,historyPending} = this.session;
                const blocked = this.blocked;
                untrack(() => this.update(online && !blocked ? pair : null, deadline, history.length, actionStatus?.state, historyPending));
            });
        });
    }
    async join(endpoint: string, room: string, current: () => boolean) {
        await this.manage(async () => {
            const profile = this.profile;
            const s = this.session;
            if (s.online && s.endpoint !== endpoint) throw new Error('请先退出原服务器的房间');
            this.targetRoom = room;
            if (!s.online) {
                const existing = storedIdentity(endpoint, profile.id);
                const register = {display_name:profile.nickname,bot:true,
                    avatar:profile.provider === 'deepseek' ? 242 : profile.provider === 'openai' ? 240 : 241};
                await s.login(endpoint, existing ? undefined : register);
                if (s.online && s.bound === null && existing && s.displayName !== profile.nickname) {
                    if (!await s.op('logout')) throw new Error(s.notice || '旧身份注销结果未确认');
                    await s.login(endpoint,register);
                }
                if (!s.online) throw new Error(s.notice || '登录失败');
            }
            if (s.bound !== null && s.bound !== room) {
                this.blockWrongRoom();
                throw new Error('已恢复到其他房间，请先退出');
            }
            if (s.bound === null) {
                // New rooms may take a directory publication cycle to appear. Only retry reads.
                for (let i=0;i<8 && current() && s.online && !s.rooms.some(r=>r.id===room);i++) {
                    await new Promise(resolve=>setTimeout(resolve,200));
                    await s.directory();
                }
                if (!current()) throw new Error('已离开原房间');
                await s.join(room,current);
            }
            if (s.bound !== room) throw new Error(s.notice || s.managementStatus || '入房结果未确认');
            this.status = '已入房';
        });
    }
    async manage(work: () => Promise<void>) {
        if (this.busy) throw new Error('此席位正在处理上一项操作');
        this.busy = true;
        try { await work(); } finally { this.busy = false; }
    }
    close() {
        this.cancel();
        this.disposeEffect();
        this.session.reset();
    }
    private cancel() {
        clearTimeout(this.wakeTimer);
        clearTimeout(this.consultationTimer);
        if (this.controller) this.lastInput = '';
        this.controller?.abort();
        this.controller = undefined;
        if (this.status === '思考' || this.status === '排队') this.status = '待机';
        this.pendingOptions = undefined;
        this.pendingDiscussionUntil = undefined;
        this.wakeAfter = 0;
    }
    private blockWrongRoom() {
        this.blocked = 'room';
        this.cancel();
        this.status = '恢复到其他房间，等待核对';
    }
    private rejectSubmission(key: string, reason: string) {
        this.invalidOptions.set(key,(this.invalidOptions.get(key) ?? 0)+1);
        this.feedback = reason;
        this.lastInput = '';
    }
    retry(endpoint: string, room: string | null) {
        const s = this.session;
        if (!this.blocked || !s.online || !s.pair || room === null || s.bound !== room || s.endpoint !== endpoint) return;
        this.targetRoom = room;
        this.failures = 0; this.lastInput = this.feedback = '';
        this.configurationFailures = 0;
        this.speechRecovery = 'none';
        this.attempts = 0;
        this.status = '待机';
        this.blocked = null;
    }
    private update(pair: Pair | null, clockDeadline = this.session.deadline, _historyLength?: number, _state?: string,
        historyPending = this.session.historyPending) {
        const s = this.session;
        // Reconnect may deliver a playable snapshot before the join operation sees its reply.
        if (pair && s.online && pair.room.room_id !== this.targetRoom) this.blockWrongRoom();
        if (pair) s.queue?.releaseExpired(pair);
        if (!pair?.room.running || !pair.self.current_game || !s.client || !s.online || this.blocked) {
            this.cancel();
            return;
        }
        const identity = s.client.credentials?.recordingKey;
        const turn = turnScope(pair);
        const scope = JSON.stringify([s.endpoint,identity,turn]);
        const board = pair.room.current_game!;
        const memoryScope = JSON.stringify([s.endpoint,identity,pair.self.user_id,pair.room.room_id,pair.room.game_id,pair.self.private_stream_id]);
        if (memoryScope !== this.memoryScope || this.night !== board.night) {
            this.chatCount.clear();
            if (memoryScope !== this.memoryScope) { this.reviewed = {}; this.notes=undefined; }
            this.memoryScope = memoryScope; this.night = board.night;
        }
        if (scope !== this.scope) {
            this.cancel();
            this.speechRecovery = 'none';
            this.status = '待机';
            this.scope = scope; this.consumed.clear(); this.invalidOptions.clear(); this.consulted = ''; this.consultUntil = this.discussionDeadline = this.reconsidered = 0;
            this.submittedSkills.clear();
            this.unconfirmed = undefined;
            this.before = undefined; this.recallClosed = false;
            this.failures = this.attempts = 0; this.feedback = this.search = this.lastInput = '';
        }
        const offered = actionsFor(pair);
        if (this.pendingOptions) {
            const current = new Set(offered.map(a=>JSON.stringify(a)));
            if (this.pendingOptions.some(a=>!current.has(JSON.stringify(a)))) this.cancel();
        }
        if (clockDeadline === null) { this.cancel(); return; }
        const rows = s.history;
        const frames = s.evidenceFrames;
        // A reconnect can restore action permissions before either journal has delivered its backlog.
        if (historyPending) {
            if (this.pendingOptions) this.cancel();
            this.status = '等待对局记录';
            return;
        }
        s.queue?.restore(pair);
        s.queue?.reconcileObserved(pair);
        if (this.unconfirmed && !s.queue?.hasPending) {
            const {key,remember} = this.unconfirmed;
            this.unconfirmed = undefined;
            const receipt = s.actionStatus;
            // Dismissing an inconclusive write still suppresses an automatic duplicate.
            if (receipt?.key === key && receipt.state === 'failed') this.rejectSubmission(key,receipt.code ?? '提交失败');
            else remember();
        }
        if (this.lastReceipt !== s.actionStatus) {
            this.lastReceipt = s.actionStatus;
            if (s.actionStatus?.state === 'accepted') this.failures = 0;
        }
        const remaining = clockDeadline - performance.now();
        const deadline = clockDeadline - 200;
        const latestDiscussion = deadline - MIN_BALLOT_TIME_MS;
        if (this.pendingDiscussionUntil !== undefined && latestDiscussion < this.pendingDiscussionUntil) {
            // A calibration can take back time already allocated to a queued or running discussion.
            if (remaining <= 10000 || performance.now() >= latestDiscussion) this.cancel();
            else {
                clearTimeout(this.consultationTimer);
                this.consultationTimer = setTimeout(()=>this.update(s.pair),latestDiscussion-performance.now()+1);
            }
        }
        if (this.controller) { refreshMoveDeadlines(); return; }
        if (this.failures >= 2 || this.attempts >= MAX_WINDOW_CALLS || s.queue?.hasPending || performance.now() < this.wakeAfter) return;
        if (remaining < 400) return;
        const received = rows.filter(r => relevantChat(pair,r.event));
        const newChat = received.filter(r=>r.live);
        const nightWindows = new Set(rows.filter(r=>r.event.event==='window_opened' && r.event.night===board.night).map(r=>r.event.window_id));
        nightWindows.add(pair.room.window_id);
        const hand = pair.self.current_game;
        let menu = offered.filter(a => {
            const key = actionKey(a);
            if (this.consumed.has(key) || (this.invalidOptions.get(key) ?? 0)>=2) return false;
            // The server can reopen a skill in the same window after its target or helper leaves.
            const prior = this.submittedSkills.get(key);
            if (prior && allowed(pair,a,prior)) return false;
            if (a.action !== 'game_chat') return true;
            if (a.channel === 'game') return !this.consumed.has('end_speech') && !hasSpoken(pair,rows) &&
                this.speechRecovery !== 'used' && (this.speechRecovery !== 'pending' || deadline - performance.now() >= MIN_SPEECH_RECOVERY_MS);
            const sentRows = rows.filter(r => r.event.event === 'chat' && r.event.channel === a.channel &&
                r.event.decision_id === a.decision_id && r.event.sender === pair.self.user_id &&
                (a.decision_id !== undefined || nightWindows.has(r.event.window_id)));
            const sent = Math.max(this.chatCount.get(key) ?? 0,sentRows.length);
            const last = newChat.filter(r => r.event.channel === a.channel && r.event.decision_id === a.decision_id).at(-1);
            const peerSpoke = last && !this.consumed.has(key + '/' + last.event.seq) &&
                (!sentRows.length || compareSeq(last.event.seq,sentRows.at(-1)!.event.seq)>0);
            const recovered=received.some(r=>!r.live && r.event.channel===a.channel && r.event.decision_id===a.decision_id);
            return remaining > 5000 && sent < 2 && (peerSpoke || (sent === 0 && !recovered && (a.channel !== 'faction' || board.night_step==='wolves')));
        });
        if (!menu.length) { this.status = '待机'; return; }
        const faction = menu.find(a=>a.channel==='faction');
        const wolf = menu.some(a=>a.skill==='wolf_attack');
        const otherWolf = newChat.filter(r=>r.event.channel==='faction').at(-1)?.event.seq;
        const promptId = otherWolf ?? 'opening';
        const packmates = Array.isArray(hand.mutual_wolves) ? hand.mutual_wolves : [];
        const leader = Math.min(hand.seat,...board.participants.filter(p => p.alive && packmates.includes(p.seat)).map(p => p.seat));
        // Give the first speaker and then a teammate a bounded chance to exchange views before either locks a ballot.
        // All optional discussion in this window shares a cutoff, leaving time for a separate ballot call.
        if (wolf && !this.discussionDeadline) {
            const reserve = Math.min(MAX_BALLOT_RESERVE_MS, Math.max(MIN_BALLOT_TIME_MS,remaining/2));
            this.discussionDeadline = deadline - reserve;
        }
        const talkUntil = Math.min(this.discussionDeadline,latestDiscussion);
        const canDiscuss = wolf && offered.some(a=>a.channel==='faction') && remaining>10000 && talkUntil-performance.now()>400;
        if (canDiscuss && !otherWolf && (leader!==hand.seat || this.consulted==='opening')) {
            if (!this.consultUntil) this.consultUntil=performance.now()+Math.min(6000,remaining/4);
            const delay=this.consultUntil-performance.now();
            if (delay>0) {
                clearTimeout(this.consultationTimer);
                this.consultationTimer=setTimeout(()=>this.update(s.pair),Math.min(delay,talkUntil-performance.now())+1);
                this.status='等待狼队意见'; return;
            }
        }
        const discussion=Boolean(canDiscuss && faction && this.consulted!==promptId);
        if (discussion) menu=[faction!];
        else if (wolf) menu=menu.filter(a=>a.channel!=='faction');
        const config = modelConfig(this.profile);
        const speech = config.provider === 'deepseek' && config.model === providers.deepseek.model &&
            board.speaker === hand.seat ? menu.find(a => a.action === 'game_chat' && a.channel === 'game') : undefined;
        const recovering = !!speech && this.speechRecovery === 'pending';
        if (recovering) menu = [speech];
        const speechMode = recovering ? 'recovery' : speech ? 'primary' : undefined;
        const basis=decisionBasis(pair,rows);
        const stamp = JSON.stringify([scope,menu,basis,this.consulted,this.search,this.before,this.recallClosed,this.feedback,speechMode]);
        if (stamp === this.lastInput) return;
        this.lastInput = stamp;
        this.pendingOptions = [...menu];
        if (menu.every(a => a.action === 'game_chat' && a.channel !== 'game' || a.action === 'sheriff_candidacy' && !a.standing?.includes(true) ||
            a.action === 'use_skill' && ['self_destruct','self_destruct_attack','duel'].includes(a.skill ?? ''))) menu.push({action:'wait'});
        const controller = this.controller = new AbortController();
        const client = s.client;
        const requestDeadline = discussion ? talkUntil : deadline;
        const actionDeadline = () => Math.min(requestDeadline, (s.deadline ?? 0) - 200 - (discussion ? MIN_BALLOT_TIME_MS : 0));
        this.pendingDiscussionUntil = discussion ? talkUntil : undefined;
        const archive = client.recordings;
        const game = pair.room.game_id!;
        const stream = pair.self.private_stream_id;
        const started = performance.now();
        this.status = '排队';
        const run = async () => {
            let history = rows;
            const finalSeconds = () => actionDeadline() - performance.now() <= FINAL_MOVE_RESERVE_MS;
            if (!finalSeconds() && (this.search || rows.length === 0 || client.recordingGap)) {
                try { history = await client.history(pair); } catch { /* Live history remains available. */ }
            }
            if (!this.notes && !controller.signal.aborted && !finalSeconds()) {
                const saved=await archive?.recentChoices(game,stream).catch(()=>[]);
                if (!controller.signal.aborted) this.notes=saved ?? [];
            }
            if (controller.signal.aborted) return;
            history=historyAtDecision(pair,rows,history);
            const {search,feedback,reviewed,notes} = this;
            const window = /^窗口\s*(\d+)$/.exec(search)?.[1];
            const lookup = (window || search === '警选') ? await archive?.evidence(pair,frames,window) : undefined;
            const recalledSnapshots = window ? lookup?.frames : undefined;
            const campaign = search === '警选' && lookup ? campaignEvidence(lookup.frames) : undefined;
            const page = search ? recallPage(history,search,this.before,campaign ?? recalledSnapshots,board.participants) : undefined;
            if (controller.signal.aborted) return;
            // A lookup needs a second inference. Keep one dispatch and time for that actual move.
            const offerRecall = !this.recallClosed && !recovering && this.attempts < MAX_WINDOW_CALLS-1 && history.length > 0 &&
                actionDeadline()-performance.now() > (speechMode ? 4 : 2)*FINAL_MOVE_RESERVE_MS;
            if (offerRecall) menu.push({action:'recall'});
            const gap = s.gap || !!s.recoveryError || !!lookup?.gap;
            const observe = (remainingMs: number) => observation(pair,menu,history,gap,remainingMs,search,feedback,reviewed,discussion,notes,recalledSnapshots,page);
            const delivered=evidenceWaters(history);
            let input: string | undefined;
            let queuedMs: number | undefined;
            const result = await requestMove({...config,kind:'decision',optionCount:menu.length,speechMode},
                actionDeadline,controller.signal,remainingMs => {
                    const latest = s.pair;
                    if (!latest?.room.running || !latest.self.current_game || s.historyPending || s.queue?.hasPending || this.blocked || !s.online ||
                        s.client !== client || turnScope(latest) !== turn || decisionBasis(latest,s.history) !== basis) return null;
                    if (recovering && (remainingMs < MIN_SPEECH_RECOVERY_MS || hasSpoken(latest,s.history))) return null;
                    if (offerRecall && finalSeconds()) { this.recallClosed = true; return null; }
                    return input = observe(remainingMs);
                },() => {
                    if (recovering) this.speechRecovery = 'used';
                    this.reviewed=delivered; this.status = '思考'; this.calls++; this.attempts++; queuedMs = performance.now()-started;
                });
            // Recording and submitting the result can still be pending after the Worker has finished.
            if (this.controller === controller) this.status = '待机';
            if (result === null) {
                // Rebuild the menu and any requested archive evidence from the current seat before spending a request.
                if (this.controller === controller) this.lastInput = '';
                return;
            }
            if (this.controller === controller) {
                this.pendingOptions = undefined;
                this.pendingDiscussionUntil = undefined;
            }
            const elapsedMs = performance.now()-started;
            const entry = {version:pair.room.version,window:pair.room.window_id,publicSeq:delivered.public,privateSeq:delivered.private,
                model:config.model,provider:config.provider,speechMode,promptVersion:9,input:input ?? observe(0),queuedMs:queuedMs ?? elapsedMs,elapsedMs,result};
            const record = async (outcome: string, note?:PriorChoice) => {
                try { await archive?.decision(game,stream,{...entry,outcome,note}); }
                catch { if (this.scope === scope) s.gap = true; }
            };
            const current = s.pair;
            if (!current || controller.signal.aborted || s.client !== client || this.scope !== scope || turnScope(current) !== turn ||
                !current.room.running || s.historyPending || this.blocked || !s.online) { await record('已过期'); return; }
            if (performance.now() >= Math.min(deadline,(s.deadline ?? 0) - 200)) {
                this.status = '行动窗口已结束'; await record('已过期'); return;
            }
            if (!result.ok) {
                this.status = this.feedback = result.detail;
                const badConfig = result.status === 400 || result.status === 422;
                this.configurationFailures = badConfig ? this.configurationFailures+1 : 0;
                if (offerRecall && result.reason === 'timeout') this.recallClosed = true;
                // A failed optional exchange must leave the required ballot its own attempt budget.
                if (speechMode === 'primary' && queuedMs !== undefined && result.reason) this.speechRecovery = 'pending';
                else if (discussion) this.discussionDeadline = performance.now();
                else if (!recovering) this.failures++;
                if (this.configurationFailures >= 2 || result.status === 401 || result.status === 403 || result.status === 402 || result.status === 404) {
                    this.blocked = 'model';
                    this.status = result.detail;
                }
                if (result.status === 429) {
                    const delay = Math.max(300,result.retryAfterMs ?? 1000);
                    this.wakeAfter = performance.now() + delay;
                    if (this.wakeAfter < deadline) this.wakeTimer = setTimeout(() => this.update(s.pair),delay+5);
                }
                await record(result.detail); return;
            }
            this.configurationFailures = 0;
            // A Worker message can run before an overdue timer. Also honor a shorter clock calibration.
            const cutoff = actionDeadline();
            if (performance.now() >= cutoff) { await record('已过期'); return; }
            const selected = menu[result.move.option];
            if (recovering && (current.room.current_game?.speaker !== hand.seat || s.queue?.hasPending || hasSpoken(current,s.history))) {
                await record('已过期'); return;
            }
            if (!recovering && this.reconsidered<2 && cutoff-performance.now()>5000 && basis!==decisionBasis(current,s.history)) {
                this.reconsidered++; this.lastInput=''; await record('新证据到达，重新评估'); return;
            }
            if (selected.action === 'recall') {
                this.failures = 0;
                this.feedback = '';
                // A calibration can shorten an in-flight turn. Only a lookup needs another model call.
                if (finalSeconds()) {
                    this.recallClosed = true; this.search = ''; this.before = undefined;
                    void record('剩余时间用于行动'); return;
                }
                const query = result.move.text.trim().slice(0,100) || 'chat';
                if (query === '更早' || query === search) {
                    if (page?.next) this.before = page.next;
                    else this.recallClosed = true;
                } else {
                    this.search = query;
                    this.before = undefined;
                }
                await record('回查本人历史'); return;
            }
            if (selected.action === 'wait') {
                this.failures = 0;
                if (discussion) this.consulted=promptId;
                this.status = '等待新消息'; await record('等待'); return;
            }
            const args = moveArgs(current,selected,result.move);
            const key = actionKey(selected);
            if (!args) {
                this.status = this.feedback = '选项已失效或参数不合法，请按最新候选选择';
                if (speechMode === 'primary' && selected === speech) this.speechRecovery = 'pending';
                else if (!recovering) this.invalidOptions.set(key,(this.invalidOptions.get(key) ?? 0)+1);
                await record(this.status); return;
            }
            const privateChat = selected.action === 'game_chat' && selected.channel !== 'game';
            const currentBoard = current.room.current_game;
            const signup = selected.action === 'sheriff_candidacy' && currentBoard?.phase === 'sheriff_signup';
            if (signup) {
                // A changed public candidate list can reopen the signup decision, but an identical declaration cannot loop.
                if (current.self.current_game?.submitted.some(a=>a.action===selected.action && a.standing===args.standing) ||
                    currentBoard.candidates.includes(hand.seat) === args.standing && this.consumed.has(key+'/'+args.standing)) {
                    this.status='等待竞选变化'; await record('维持报名选择'); return;
                }
            }
            const remember = () => {
                if (privateChat && this.memoryScope === memoryScope && this.night === board.night)
                    this.chatCount.set(key,(this.chatCount.get(key) ?? 0)+1);
                if (this.scope !== scope) return;
                if (privateChat) {
                    if (discussion) this.consulted = promptId;
                    for (const row of newChat.filter(r => r.event.channel === selected.channel && r.event.decision_id === selected.decision_id))
                        this.consumed.add(key + '/' + row.event.seq);
                } else if (signup) this.consumed.add(key+'/'+args.standing);
                else if (selected.action==='use_skill') this.submittedSkills.set(key,args);
                else this.consumed.add(key);
            };
            this.status = '等待回执';
            const accepted = await s.act(selected,args);
            if (accepted && this.scope === scope) this.failures = 0;
            const outcome = accepted ? '已受理' : s.actionStatus?.code ?? s.actionStatus?.state ?? '结果未确认';
            const rejected = !accepted && s.actionStatus?.state === 'failed';
            if (rejected) {
                if (this.scope === scope) this.rejectSubmission(key,outcome);
            } else if (!accepted && this.scope === scope && s.queue?.hasPending) {
                // The queue blocks further writes while it checks this command, including across reconnect.
                this.unconfirmed = {key,remember};
            } else remember();
            const note = accepted && ['vote','sheriff_candidacy','decision','use_skill'].includes(selected.action) ? {
                window:entry.window,action:key,targets:result.move.targets,choice:result.move.choice,
                stance:result.move.text.slice(0,140),publicSeq:delivered.public,privateSeq:delivered.private,
            } : undefined;
            if (note && this.memoryScope===memoryScope) this.notes=[...(this.notes ?? []),note].slice(-6);
            if (this.scope === scope && !controller.signal.aborted) { this.status = outcome; this.feedback = accepted ? '' : outcome; }
            await record(outcome,note);
        };
        void run().catch(() => { if (!controller.signal.aborted) { this.status = '无法处理本席决策'; this.failures++; } }).finally(() => {
            if (this.controller === controller) {
                this.controller = undefined;
                this.pendingOptions = undefined;
                this.pendingDiscussionUntil = undefined;
                if (s.online && !this.blocked) this.update(s.pair);
            }
        });
    }
}
