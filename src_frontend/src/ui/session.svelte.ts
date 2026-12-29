import { GameSession } from '../session/game-session.svelte';
import { isId, type Fields, type Pair, type Participant } from '../protocol/messages';
import { upgradeSeatMarks } from './seat-marks.svelte';
import { acceptDraft, chatChannels, pruneDrafts, type ChatChannel, type Drafts } from './chat/channels';
import { reason } from './session-errors';

type Navigate = (view: 'login' | 'lobby' | 'table') => void;

/** Presentation and draft state follow the human's audience, including across a reconnect. */
export class HumanSession {
    readonly game:GameSession;
    deckResetAt = $state('0');
    messages = $state.raw<Fields[]>([]);
    // Reading progress follows the retained history. Drafts also depend on who can receive them.
    chatRead = $state<Record<string,string>>({});
    chatDrafts = $state<Drafts>({});
    channels = $state.raw<ChatChannel[]>([]);
    private chatRunning?: boolean;
    private roomMessageIndex = 0;
    closedGame = $state.raw<{room:string; game:string; players:Participant[]} | null>(null);

    constructor(navigate:Navigate) {
        this.game = new GameSession({
            reset:() => {
                this.clearChat();
                this.closedGame = null;
                this.deckResetAt = '0';
            },
            connected:(identity,reconnect) => upgradeSeatMarks(this.game.endpoint,identity,reconnect),
            stopped:() => navigate('login'),
            roomChanged:room => {
                this.deckResetAt = '0';
                navigate(room === null ? 'lobby' : 'table');
            },
            lobby:() => { if (this.chatRunning !== undefined) this.clearChat(); },
            snapshot:(pair,previous,changedScope) => this.snapshot(pair,previous,changedScope),
            message:m => this.receive(m),
            history:() => this.reconcileChatEcho(),
            action:state => {
                if (state === 'unknown') this.reconcileChatEcho();
                const id = state === 'accepted' && this.game.queue?.acceptedChatId;
                if (id) acceptDraft(this.chatDrafts,id);
            },
        });
    }

    get notice() { return this.game.issue ? reason(this.game.issue) : ''; }

    // Chat has its own progress indicator. A failed or unresolved write still needs recovery controls.
    get turnFeedback() {
        const status=this.game.actionStatus;
        if (!status || status.state==='accepted') return;
        if (/^(game_chat|spectator_chat)(\/|$)/.test(status.key) && ['queued','sending','checking'].includes(status.state)) return;
        return status;
    }

    private clearChat() {
        this.messages = [];
        this.channels = [];
        this.chatRead = {};
        this.chatDrafts = {};
        this.chatRunning = undefined;
    }

    private snapshot(pair:Pair, previous:Pair|null, changedScope:boolean) {
        const game = this.game;
        if (changedScope) this.clearChat();
        else if (this.chatRunning !== pair.room.running) this.chatDrafts = {};
        this.chatRunning = pair.room.running;
        this.channels = chatChannels(pair);
        pruneDrafts(this.chatDrafts,this.channels);
        if (previous && previous.room.window_id !== pair.room.window_id && !game.queue?.hasPending && this.turnFeedback)
            game.actionStatus = null;
        game.queue?.restore(pair);
    }

    private receive(m:Fields) {
        const {client,pair,bound} = this.game;
        if (m.event === 'deck_reset' && m.room_id === client?.feed?.roomId && isId(m.version)) this.deckResetAt = m.version;
        if (m.room_id === bound && !pair?.room.running &&
            ['chat','member_joined','member_left','member_kicked','host_changed'].includes(String(m.event))) {
            const member = pair?.room.members.find(p => p.user_id === (m.sender ?? m.user_id));
            // Capture the seat at delivery, including a spectator's explicit null.
            const seat = typeof m.seat === 'number' ? m.seat : member?.seat ?? null;
            this.messages = [...this.messages.slice(-255), {...m, name:m.name ?? this.game.memberName(m.sender ?? m.user_id), seat, local_index:++this.roomMessageIndex}];
        }
        if (m.event === 'room_closed') {
            const room = pair?.room;
            const ended = room?.current_game ?? (room?.last_result?.outcome?.reason === 'room_closed' ? room.last_result : null);
            if (room && ended) this.closedGame = {room:room.room_id,game:ended.game_id,players:ended.participants};
        }
    }

    private reconcileChatEcho() {
        const {pair,actionStatus,queue} = this.game;
        if (pair && actionStatus?.state === 'unknown') queue?.confirmChatEcho(pair);
    }
}
