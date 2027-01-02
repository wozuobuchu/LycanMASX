<script lang="ts">
    import { getConfirm } from './overlays';
    const confirmAction=getConfirm();
    import { defaultText as base } from '../i18n/index.ts';
    import Caption from './components/Caption.svelte';
    import { templates as templateSample, type TemplateId } from '../data/catalog.ts';
    import { localized, t } from '../i18n/ui.ts';
    import { onMount, tick, untrack } from 'svelte';
    import { presetName } from './game-labels';
    import { DeckLock } from './deck-lock.svelte';
    import { isAdminId } from '../protocol/messages';
    import type { Pair, Action } from '../protocol/messages';
    import type { HumanSession } from './session.svelte';
    import { TableTurn } from './table-turn.svelte';
    import { SeatMarks } from './seat-marks.svelte';
    import { observeTable } from './table/layout';
    import { observeClock } from './table/clock';
    import { TableSheets } from './table/sheets.svelte';
    import { observePlayback, publicCue, type Announcement } from './judge-playback';
    import MirrorCourt from './table/MirrorCourt.svelte';
    import Audience from './table/Audience.svelte';
    import PlayerDock from './table/PlayerDock.svelte';
    import TableStatus from './TableStatus.svelte';
    import TableSeat from './TableSeat.svelte';
    import { roleTone } from './guide/palette';
    import { type RoleId } from '../data/catalog';
    import PersonalHand from './PersonalHand.svelte';
    import PrivateKnowledge from './PrivateKnowledge.svelte';
    import LastResult from './LastResult.svelte';
    import Configuration from './Configuration.svelte';
    import TableDeck from './TableDeck.svelte';
    import GameGlyph from './GameGlyph.svelte';
    import InfoCells from './InfoCells.svelte';
    import { pendingChoices } from './chat-attention';
    import Chat from './Chat.svelte';
    import './table.css';
    import './table/court.css';
    import './table/seats.css';
    import './table/dock.css';
    import './table/layers.css';
    import './table/chat.css';

    let {session, pair}: {session:HumanSession; pair:Pair} = $props();
    const room=$derived(pair.room), self=$derived(pair.self);
    const membersBySeat=$derived(new Map(room.members.map(m=>[m.seat,m])));
    const playersBySeat=$derived(new Map(room.current_game?.participants.map(p=>[p.seat,p])));
    const role=$derived(self.current_game?.role);
    const tint=$derived(role && Object.hasOwn(roleTone,role) ? roleTone[role as RoleId] : undefined);
    const name=$derived(presetName(room.preset_key));
    const sample=$derived(room.preset_key ? templateSample[room.preset_key as TemplateId]?.name ?? base('custom') : base('custom'));
    const gameScope=$derived(JSON.stringify([session.game.endpoint,self.user_id,room.room_id,room.game_id,session.game.client?.credentials?.recordingKey]));
    const scope=$derived(JSON.stringify([gameScope,room.running,self.private_stream_id]));
    const windowKey=$derived(JSON.stringify([scope,room.window_id]));
    function turnFor(key:string) { return untrack(()=>new TableTurn(()=>pair,key)); }
    const turn=$derived(turnFor(windowKey));
    const marks=$derived.by(()=>{
        const key=gameScope;
        return untrack(()=>new SeatMarks(key));
    });
    $effect(()=>{
        const current=turn, actions=self.actions;
        untrack(()=>current.reconcile(actions));
    });
    const configurable=$derived(!room.running && self.actions.some(a=>a.action==='set_template'));
    const lockScope=$derived(configurable && isAdminId(self.user_id)
        ? JSON.stringify([session.game.endpoint,session.game.client?.credentials?.recordingKey,self.user_id,room.room_id,self.private_stream_id,room.game_id]) : null);
    const lock=$derived.by(()=>{
        const key=lockScope, resetAt=session.deckResetAt;
        return key ? untrack(()=>new DeckLock(key,room.configuration.deck,resetAt,()=>room.version)) : undefined;
    });
    let settings:HTMLDialogElement, table:HTMLElement, heading:HTMLElement, roster:HTMLElement;
    let chat=$state<Chat>(), editing=$state(false), unread=$state(0), compact=$state(false);
    const sheets=new TableSheets(()=>compact);
    const choices=$derived(pendingChoices(turn.tasks, self.current_game?.submitted ?? [],windowKey,room.current_game?.phase,turn.active));
    onMount(()=>observeTable(table,heading,roster,value=>compact=value));

    let seconds=$state<number|null>(null);
    const expired=$derived(seconds===0);
    $effect(()=>observeClock(session.game.deadline,value=>seconds=value));

    let announcement=$state.raw<Announcement | null>(null);
    const tableFeed=$derived(session.game.client?.feed?.pair===pair ? session.game.client.feed : null);
    $effect(()=>{
        const feed=tableFeed;
        if(feed) return untrack(()=>observePlayback(feed,item=>announcement=item));
    });
    const publicNotice=$derived(publicCue(announcement,room.current_game));
    const dealing=$derived(publicNotice?.motion==='night' && room.current_game?.night===1);
    const seatAnnouncement=$derived(room.current_game ? publicNotice : null);
    $effect(()=>{if(!configurable && editing){editing=false;settings?.close();}});
    function configure(){if(configurable){editing=true;settings.showModal();}}
    function selectAction(a:Action){turn.open(a);sheets.drawer=null;}
    async function openChat(){sheets.openChat();await tick();await chat?.focusPublic();}
    const roomOps:Record<string,string>=localized({leave_room:'leaveRoom', close_room:'closeRoom', force_abort:'abortGame'});
    async function manage(op:string) {
        if(!self.room_operations.some(o=>o.op===op)) return;
        const leaving = op === 'leave_room';
        const feed=session.game.client?.feed, before=pair;
        if (!leaving || room.running) {
            if (!await confirmAction(()=>leaving ? t('leavingNowQuitsThisGame') : t('confirmAction', {action:roomOps[op]}))) return;
        }
        if (!feed || session.game.client?.feed!==feed || !feed.permitsRoomOperation(before,op)) return;
        void session.game.op(op);
    }
</script>
<div class="live-table" bind:this={table} data-room={room.room_id} data-game={room.game_id} data-running={room.running} data-preset={room.preset_key ?? 'custom'}>
    <span hidden id="room-unread">{t('unread', {count:unread})}</span>
    <header class="table-heading page-heading" bind:this={heading}>
        <div><h1><Caption value={name} {sample}/></h1><InfoCells label={t('tableInfo')} samples={[base('room',{room:room.room_id}),base('host',{name:base('tbd')}),base('label16Players',{count:room.members.length})]} items={[t('room', {room:room.room_id}),t('host', {name:room.members.find(m=>m.user_id===room.host_id)?.name ?? t('tbd')}),t('label16Players', {count:room.members.length})]}/></div>
        <div class="heading-tools">
            <TableDeck {name} {sample} {lock} configuration={room.current_game?.configuration ?? room.configuration}/>
            <button class="icon-button" aria-label={t('deckRules')} title={t('deckRules')} disabled={!configurable} onclick={configure}><GameGlyph name="gear" size={20}/></button>
            <button class="icon-button" aria-label={t('roomSettings')} title={t('roomSettings')} popovertarget="room-operations"><GameGlyph name="more"/></button>
            <div class="table-menu" id="room-operations" popover="auto">
                {#each self.room_operations.filter(o=>o.op in roomOps) as o}
                    <button aria-busy={!!session.game.sending[o.op]} popovertarget="room-operations" popovertargetaction="hide" onclick={()=>manage(o.op)}>
                        <Caption fixed id={o.op==='leave_room'?'leaveRoom':o.op==='close_room'?'closeRoom':'abortGame'}/>
                    </button>
                {/each}
            </div>
        </div>
        {#if compact}<nav class="drawer-tools" aria-label={t('tableTools')}><button onclick={()=>sheets.drawer='hand'}><GameGlyph name="hand"/><Caption id="myHand"/></button><button aria-label={t('openChat')} aria-describedby={unread ? "room-unread" : undefined} onclick={()=>sheets.drawer='chat'}><GameGlyph name="chat"/><Caption id="chat"/>{#if unread}<b>{unread}</b>{/if}</button></nav>{/if}
    </header>
    <div class="table-columns">
        <div class="table-center">
            <div class="roster-play" bind:this={roster}>
                <MirrorCourt {dealing} bulletin={publicNotice} count={room.player_count} seated={room.members.filter(m=>m.seat!==null).length} announcement={seatAnnouncement}>
                    {#snippet mirror()}
                        <TableStatus {compact} {lock} {pair} session={session.game} {seconds} announcement={publicNotice}/>
                    {/snippet}
                    {#snippet seat(index)}
                        <TableSeat number={index} member={membersBySeat.get(index)} player={playersBySeat.get(index)} {pair} session={session.game} {turn} {marks} {expired} announcement={seatAnnouncement}/>
                    {/snippet}
                    {#snippet observers()}
                        {const audience = $derived(room.members.filter(m=>m.seat===null))}
                        <Audience count={audience.length}>
                            {#each audience as member (member.user_id)}
                                <TableSeat number={null} {member} {pair} session={session.game} {turn} {expired}/>
                            {/each}
                        </Audience>
                        {#if !room.current_game && room.last_result}
                            {#key room.last_result.game_id}<LastResult result={room.last_result} userId={self.user_id}/>{/key}
                        {/if}
                    {/snippet}
                </MirrorCourt>
                <PlayerDock {turn} {session} {expired} {openChat} notice={room.current_game ? announcement : null}>
                    {#snippet hand()}
                        <dialog class="personal-column side-sheet" aria-label={t('myHand')} style:--tint={tint} bind:this={sheets.hand} oncancel={()=>sheets.drawer=null}>
                            {#if compact}<button class="dismiss icon-button" aria-label={t('closeHand')} onclick={()=>sheets.drawer=null}><GameGlyph name="close"/></button>{/if}
                            <PersonalHand {dealing} {pair} {turn} {expired} {selectAction}/>
                            {#if self.current_game}
                                {#key scope}<PrivateKnowledge hand={self.current_game}/>{/key}
                            {/if}
                        </dialog>
                    {/snippet}
                </PlayerDock>
            </div>
        </div>
        {#if sheets.folded && !compact}
            <button class="edge-tab chat-return" aria-controls="chat-sheet" aria-expanded="false" aria-label={t('expandChat')} aria-describedby={unread ? "room-unread" : undefined} bind:this={sheets.opener} onclick={sheets.expandChat}>
                <GameGlyph name="chat"/><Caption id="chat"/>{#if unread}<b>{unread}</b>{/if}
            </button>
        {/if}
        <dialog id="chat-sheet" class="chat-column side-sheet" aria-label={t('chat')} bind:this={sheets.chat} oncancel={()=>sheets.drawer=null}>
            {#key scope}<Chat bind:this={chat} {choices} suggestChat={sheets.suggestChat} {pair} {session} {expired} visible={sheets.chatVisible} onClose={sheets.foldChat} {compact} bind:pinned={sheets.pinned} bind:unread/>{/key}
        </dialog>
    </div>
    <dialog class="settings-dialog" bind:this={settings} aria-label={t('deckRules')} onclose={()=>editing=false}>
        {#if editing}<header><h2><Caption id="deckRules"/><small aria-hidden="true">ROOM RULES</small></h2><button class="icon-button" aria-label={t('closeSettings')} onclick={()=>settings.close()}><GameGlyph name="close"/></button></header>
            {#if session.game.issue}<p id="settings-notice" role="status">{session.notice}</p>{/if}<Configuration {pair} session={session.game}/>{/if}
    </dialog>
</div>
