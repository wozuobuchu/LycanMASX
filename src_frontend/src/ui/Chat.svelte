<script lang="ts">
    import Caption from './components/Caption.svelte';
    import { defaultText as base } from '../i18n/index.ts';
    import { referenceSeat } from './game-labels';
    import { t, uiLanguage } from '../i18n/ui.ts';
    import { tick, untrack } from 'svelte';
    import { playerAvatarHref } from '../data/game-art';
    import type { Fields, Pair } from '../protocol/messages';
    import { actionKey, chatText } from '../protocol/actions';
    import { seatName } from './game-labels';
    import { canSend, type ChatChannel } from './chat/channels';
    import { chatHistory, systemMessages, unreadCounts } from './chat/history';
    import { ChatViewport, revealTab, scrollTabs } from './chat/viewport.svelte';
    import type { HumanSession } from './session.svelte';
    import { ChatAttention } from './chat-attention';
    import GameGlyph from './GameGlyph.svelte';
    let {session,pair,expired,visible,onClose,compact,choices,suggestChat,pinned=$bindable(false),unread=$bindable(0)}:{session:HumanSession;pair:Pair;expired:boolean;visible:boolean;compact:boolean;choices:string[];suggestChat:(fold:boolean)=>boolean;onClose?:()=>void;pinned?:boolean;unread?:number}=$props();
    let selected=$state('main');
    const drafts=$derived(session.chatDrafts), seen=$derived(session.chatRead);
    let box:HTMLOListElement, input:HTMLTextAreaElement, strip:HTMLElement;
    const viewport = new ChatViewport();
    const room=$derived(pair.room), self=$derived(pair.self);
    const tabs=$derived(session.channels);
    const tab=$derived(tabs.find(channel=>channel.key===selected) ?? tabs[0]);
    const action=$derived(tab.action);
    // Waiting for the next audience must not blur a spectator's draft on every speech handoff.
    const editable=$derived(canSend(tab, session.game.online, expired));
    const writable=$derived(canSend(tab, session.game.online, expired, session.game.spectatorChatPending));
    function label(channel:ChatChannel) {
        if (channel.key==='main') return t('public');
        if (channel.key==='faction') return t('pack');
        if (channel.key==='spectator') return t('watching');
        return t('team', {id:channel.decision});
    }
    const audience=$derived(!room.running ? t('wholeRoom') : tab.key==='main' ? t('publicSpeech') : tab.key==='faction' ? t('knownWolvesOnly') : tab.key==='spectator' ? t('spectatorsOnly') : t('helpersInThisGroupOnly'));
    const {groups,hiddenIds}=$derived(chatHistory(tabs,session.game.history,room.running ? [] : session.messages));
    const attention = new ChatAttention();
    $effect(()=>{
        const hint=attention.update(groups,seen,self.user_id,choices,hiddenIds);
        if (hint) untrack(()=>{
            // Never switch away from a draft or move an existing reading position.
            if(suggestChat(hint.fold) && hint.channel && hint.channel!==tab.key) select(hint.channel);
        });
    });
    const lines=$derived(groups[tab.key] ?? []);
    const counts=$derived(unreadCounts(groups,seen));
    $effect(()=>{unread=Object.values(counts).reduce((a,b)=>a+b,0);});
    $effect(()=>{if (visible) return viewport.observe(box);});
    $effect.pre(()=>{
        uiLanguage();
        untrack(()=>{if (visible && box) void viewport.keepLine(box);});
    });
    $effect(()=>{if (visible) return revealTab(strip,tab.key);});
    $effect(()=>{
        const key=tab.key, last=lines.at(-1)?.id;
        if (visible && viewport.atBottom && last) {
            seen[key]=last;
            void tick().then(()=>{if (visible && tab.key===key && viewport.atBottom && box) viewport.bottom(box);});
        }
    });
    $effect(()=>{if(tab.key!==selected) select(tab.key);});
    function select(key:string) {
        selected=key;
        viewport.atBottom=true;
        void tick().then(()=>{if (box && visible && tab.key===key) viewport.bottom(box);});
    }
    export async function focusPublic(){select('main');await tick();input?.focus();}
    const participants=$derived((room.current_game ?? room.last_result)?.participants ?? []);
    function senderSeat(m:Fields) {
        if (typeof m.seat==='number') return m.seat;
        if (m.local_index!==undefined) return null;
        return participants.find(p=>p.user_id===m.sender)?.seat ?? null;
    }
    function person(m:Fields,id:unknown) {
        return String(m.name ?? session.game.memberName(id) ?? room.members.find(p=>p.user_id===id)?.name ?? participants.find(p=>p.user_id===id)?.display_name ?? ('UID '+id));
    }
    function send() {
        const key=tab.key, draft=drafts[key];
        if(!action || !writable || !draft || !chatText(draft.text)) return;
        // Retyping the same words creates a new draft even when an earlier receipt is still pending.
        const id=session.game.queue?.submitChat(action,draft.text);
        if (id) draft.intentId=id;
    }
</script>
<section class="chat-shell" aria-label={t('roomChat')}>
    <header class="chat-heading">
        <div class="chat-crest" aria-hidden="true">
            <svg width="29" height="22" viewBox="0 0 29 22"><path fill="currentColor" d="M1 8 12 3 7 16ZM11 16 15 3 28 1ZM13 18 22 10 24 19Z"/></svg>
            <span><Caption id="talk"/></span> <small>CONVERSATION</small>
        </div>
        {#if !compact}
            <button class="icon-button pin" aria-pressed={pinned} aria-label={t('pinChat')}
                title={pinned ? t('unpin') : t('pinChat')} onclick={()=>pinned=!pinned}>
                <svg width="19" height="19" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.6" fill={pinned ? 'currentColor' : 'none'} aria-hidden="true">
                    <path d="M12 3 21 12 17 12 12 16 12 20 4 12 8 12 12 7ZM8 16 3 21"/>
                </svg>
            </button>
        {/if}
        {#if onClose}<button class="icon-button" aria-label={compact ? t('closeChat') : t('hideChat')} onclick={onClose}>{#if compact}<GameGlyph name="close"/>{:else}<span class="fold-chevron" aria-hidden="true">❯</span>{/if}</button>{/if}
    </header>
    <div class="conversation" data-channel={tab.channel} data-invite={tab.decision}>
        <ol class="chat-history" bind:this={box} onscroll={()=>{if(visible) viewport.remember(box);}} aria-label={t('messages', {channel:label(tab)})}>
            {#each lines as line (line.id)}
                {const m = $derived(line.m)}
                <li data-line={line.id} class={[line.kind, { mine: line.kind === 'chat' && m.sender === self.user_id }]} data-channel-kind={m.channel}>
                    {#if line.kind==='system'}{person(m,m.user_id)} {systemMessages[String(m.event)]}
                    {:else if line.kind==='judge'}<b><GameGlyph name="judge" size={14}/>{t('judge')}</b>
                        {#if m.event==='ballots' && Array.isArray(m.votes)}
                            <!-- Only set the initial state so new messages preserve the reader's choice. -->
                            <details {@attach details => { details.open = untrack(() => m.kind === 'exile'); }}>
                                <summary>{line.text}</summary>
                                {#each m.votes as v}
                                    <p>{t('weight', {voter:seatName(v.seat), target:v.submission==='cast' ? seatName(v.target) : v.submission==='pending' ? t('noVote') : t('abstain'), weight:v.weight})}</p>
                                {/each}
                            </details>
                        {:else}{line.text}{/if}
                    {:else}
                        {const seat = $derived(senderSeat(m))}
                        <svg class="chat-avatar" viewBox="0 0 64 64" aria-hidden="true"><use href={playerAvatarHref(String(m.sender), m.avatar)}/></svg>
                        <div class="message-body">
                            <div class="byline"><strong>{person(m,m.sender)}</strong><span><Caption value={seat===null ? t('watching') : t('fullSeat',{seat:seatName(seat)})} sample={seat===null ? base('watching') : base('fullSeat',{seat:referenceSeat(seat)})}/></span></div>
                            <p>{m.text}</p>
                        </div>
                    {/if}
                </li>
            {:else}<li class="empty-chat">{t('noMessages')}</li>{/each}
        </ol>
        {#if !viewport.atBottom && counts[tab.key]>0}<button class="new-lines" onclick={()=>viewport.bottom(box)}>{t('new')}</button>{/if}
        <form class="composer" onsubmit={e=>{e.preventDefault();send();}}>
            <textarea bind:this={input} aria-label={t('speechText')} disabled={!editable} placeholder={audience+(editable ? '' : t('readOnly'))} rows="2" value={drafts[tab.key]?.text ?? ''}
                oninput={e=>drafts[tab.key]={text:e.currentTarget.value}} onkeydown={e=>{if(e.key==='Enter' && !e.shiftKey && !e.isComposing){e.preventDefault();send();}}}></textarea>
            <nav bind:this={strip} class="chat-tabs framed-tabs" aria-label={t('chatChannels')} onwheel={scrollTabs}>
                {#each tabs as channel (channel.key)}
                    <button type="button" title={label(channel)} data-chat-tab={channel.key} aria-pressed={tab.key===channel.key}
                        onmousedown={e=>{if (e.button===0 && document.activeElement===input) e.preventDefault();}}
                        onclick={e=>{select(channel.key);e.currentTarget.focus({preventScroll:true});}}>
                        {#if channel.decision}<Caption id="cooperate"/><bdi class="tab-title" dir="rtl">{channel.decision}</bdi>
                        {:else}
                            {label(channel)}
                        {/if}
                        {#if counts[channel.key]>0}<span class="chat-unread" aria-label={t('unread', {count:counts[channel.key]})}>{counts[channel.key]}</span>{/if}
                    </button>
                {/each}
            </nav>
            <button class="send accent-button" aria-label={t('sendSpeech')} disabled={!writable || !chatText(drafts[tab.key]?.text)} aria-busy={!!action && !!session.game.sending[actionKey(action)]}><GameGlyph name="send" size={17}/><Caption id="send"/></button>
        </form>
    </div>
</section>
