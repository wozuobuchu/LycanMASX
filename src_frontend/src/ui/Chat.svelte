<script lang="ts">
    import { tick, untrack } from 'svelte';
    import { playerAvatarHref } from '../data/game-art';
    import type { Fields, Pair } from '../protocol/messages';
    import { actionKey, chatText } from '../protocol/actions';
    import { seatName } from './game-labels';
    import { judgeEvent, periodOf, type Period } from './judge-events';
    import type { HumanSession } from './session.svelte';
    import { ChatAttention } from './chat-attention';
    import GameGlyph from './GameGlyph.svelte';
    let {session,pair,expired,visible,onClose,compact,choices,suggestChat,pinned=$bindable(false),unread=$bindable(0)}:{session:HumanSession;pair:Pair;expired:boolean;visible:boolean;compact:boolean;choices:string[];suggestChat:(fold:boolean)=>boolean;onClose?:()=>void;pinned?:boolean;unread?:number}=$props();
    let selected=$state('main');
    const drafts=$derived(session.chatDrafts), seen=$derived(session.chatRead);
    let box:HTMLOListElement, input:HTMLTextAreaElement, strip:HTMLElement;
    let atBottom=$state(true);
    const room=$derived(pair.room), self=$derived(pair.self);
    const actions=$derived(self.actions.filter(a=>a.action==='game_chat' || a.action==='spectator_chat'));
    const tabs=$derived.by(()=>{
        const tabs=[{key:'main',channel:room.running ? 'game' : 'spectator',label:'公共聊天',decision:undefined as string|undefined}];
        if (room.running && self.chat.faction) tabs.push({key:'faction',channel:'faction',label:'狼队',decision:undefined});
        for(const a of actions.filter(a=>a.channel==='collaboration' && a.decision_id!==undefined && self.chat.collaboration))
            tabs.push({key:'invite/'+a.decision_id,channel:'collaboration',label:'协作 '+a.decision_id,decision:a.decision_id});
        if(room.running && self.chat.spectator) tabs.push({key:'spectator',channel:'spectator',label:'观战',decision:undefined});
        return tabs;
    });
    const tab=$derived(tabs.find(t=>t.key===selected) ?? tabs[0]);
    const action=$derived(actions.find(a=>(a.channel ?? 'spectator')===tab.channel && a.decision_id===tab.decision));
    const writable=$derived(!!action && self.chat[tab.channel]==='write' && !(expired && action.action==='game_chat') && session.game.online);
    const audience=$derived(!room.running ? '全房可见' : tab.key==='main' ? '公开发言' : tab.key==='faction' ? '仅互认狼队友可见' : tab.key==='spectator' ? '仅观战区可见' : '仅本组协助者可见');
    const system:Record<string,string>={member_joined:'加入了房间',member_left:'离开了房间',member_kicked:'已被移出',host_changed:'成为房主'};
    type Line={id:string;live?:boolean;m:Fields;kind:'system'|'judge'|'chat';text?:string};
    const {groups,hiddenIds}=$derived.by(()=>{
        const groups:Record<string,Line[]> = Object.fromEntries(tabs.map(t=>[t.key,[]]));
        const hiddenIds:string[]=[];
        let period:Period|undefined = session.game.history[0]?.stream==='public' && session.game.history[0].event.seq==='1' ? 'start' : undefined;
        function append(m:Fields,id:string,isPublic:boolean,live:boolean,idle=false) {
            const event=String(m.event);
            if(event==='chat') {
                const key=idle || (isPublic && m.channel==='game') ? 'main' : m.channel==='collaboration' ? 'invite/'+m.decision_id : String(m.channel);
                const permitted=idle || (isPublic ? m.channel==='game' :
                    m.channel==='faction' || m.channel==='collaboration' || m.channel==='spectator');
                if (permitted && Object.hasOwn(groups,key)) groups[key].push({m,id,live,kind:'chat'});
                else if(live) hiddenIds.push(id);
            } else if(isPublic && Object.hasOwn(system,event)) groups.main.push({m,id,kind:'system'});
            else if(isPublic) {
                const item=judgeEvent(m,period);
                if(item) groups.main.push({m,id,kind:'judge',text:item.text});
                if(event==='window_opened') period=periodOf(m) ?? period;
            }
        }
        for(const row of session.game.history) append(row.event,row.stream+'/'+row.event.seq,row.stream==='public',row.live===true);
        if(!room.running) for(const m of session.messages) append(m,'room/'+m.local_index,true,true,true);
        return {groups,hiddenIds};
    });
    const attention = new ChatAttention();
    $effect(()=>{
        const hint=attention.update(groups,seen,self.user_id,choices,hiddenIds);
        if (hint) untrack(()=>{
            // Never switch away from a draft or move an existing reading position.
            if(suggestChat(hint.fold) && hint.channel && hint.channel!==tab.key) select(hint.channel);
        });
    });
    const lines=$derived(groups[tab.key] ?? []);
    const counts=$derived.by(()=>Object.fromEntries(tabs.map(t=>{
        const items=groups[t.key], read=seen[t.key], index=read===undefined ? -1 : items.findIndex(l=>l.id===read);
        return [t.key,items.length-index-1];
    })));
    $effect(()=>{unread=Object.values(counts).reduce((a,b)=>a+b,0);});
    function bottom() {if(box){box.scrollTop=box.scrollHeight;atBottom=true;}}
    let readingOffset=0;
    function onScroll() {
        // A closed dialog can report a zero-sized viewport during a pending scroll event.
        if(!visible || !box.clientHeight) return;
        readingOffset=box.scrollTop;
        atBottom=box.scrollHeight-readingOffset-box.clientHeight<30;
    }
    $effect(()=>{
        if (!visible) return;
        // Growing the composer shrinks the reading viewport without changing
        // the message list. Follow the tail only if it was already in view.
        const resize = new ResizeObserver(()=>{
            if (box.clientHeight && atBottom) bottom();
        });
        resize.observe(box);
        void tick().then(()=>{
            if(box && visible && !atBottom) box.scrollTop=readingOffset;
        });
        return ()=>resize.disconnect();
    });
    $effect(()=>{
        const key=tab.key,last=lines.at(-1)?.id,show=visible && atBottom;
        if(show && last) {seen[key]=last; tick().then(()=>{if(visible && tab.key===key && atBottom) bottom();});}
    });
    $effect(()=>{
        const available=tabs.map(t=>t.key);
        untrack(()=>{for(const key of Object.keys(drafts)) if(!available.includes(key)) delete drafts[key];});
        if(!available.includes(selected)){selected='main';atBottom=true;}
    });
    $effect(()=>{
        if (!visible) return;
        const key=tab.key;
        function revealTab(){
            const current=strip.querySelector<HTMLElement>('button[aria-pressed="true"]');
            if (!current || current.dataset.chatTab!==key) return;
            const item=current.getBoundingClientRect(), viewport=strip.getBoundingClientRect();
            if (item.left<viewport.left) strip.scrollLeft+=item.left-viewport.left;
            else if (item.right>viewport.right) strip.scrollLeft+=item.right-viewport.right;
        }
        // ResizeObserver also fires on initial layout, once the selected tab is measurable.
        const observer=new ResizeObserver(revealTab);
        observer.observe(strip);
        return ()=>observer.disconnect();
    });
    function scrollTabs(e:WheelEvent) {
        if (e.ctrlKey || e.shiftKey || e.deltaX || strip.scrollWidth<=strip.clientWidth) return;
        const previous=strip.scrollLeft;
        strip.scrollLeft+=e.deltaY*(e.deltaMode===0 ? 1 : 32);
        if (strip.scrollLeft!==previous) e.preventDefault();
    }
    function select(key:string){selected=key;atBottom=true;void tick().then(bottom);}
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
<section class="chat-shell" aria-label="房间聊天">
    <header class="chat-heading">
        <div class="chat-crest" aria-hidden="true">
            <svg width="29" height="22" viewBox="0 0 29 22"><path fill="currentColor" d="M1 8 12 3 7 16ZM11 16 15 3 28 1ZM13 18 22 10 24 19Z"/></svg>
            <span>交谈</span> <small>CONVERSATION</small>
        </div>
        {#if !compact}
            <button class="icon-button pin" aria-pressed={pinned} aria-label="固定聊天"
                title={pinned ? '取消固定' : '固定聊天'} onclick={()=>pinned=!pinned}>
                <svg width="19" height="19" viewBox="0 0 24 24" stroke="currentColor" stroke-width="1.6" fill={pinned ? 'currentColor' : 'none'} aria-hidden="true">
                    <path d="M12 3 21 12 17 12 12 16 12 20 4 12 8 12 12 7ZM8 16 3 21"/>
                </svg>
            </button>
        {/if}
        {#if onClose}<button class="icon-button" aria-label={compact ? "关闭聊天" : "收起聊天"} onclick={onClose}>{#if compact}<GameGlyph name="close"/>{:else}<span class="fold-chevron" aria-hidden="true">❯</span>{/if}</button>{/if}
    </header>
    <div class="conversation" data-channel={tab.channel} data-invite={tab.decision}>
        <ol class="chat-history" bind:this={box} onscroll={onScroll} aria-label={tab.label+'消息'}>
            {#each lines as line (line.id)}
                {const m = $derived(line.m)}
                <li class={[line.kind, { mine: line.kind === 'chat' && m.sender === self.user_id }]} data-channel-kind={m.channel}>
                    {#if line.kind==='system'}{person(m,m.user_id)} {system[String(m.event)]}
                    {:else if line.kind==='judge'}<b><GameGlyph name="judge" size={14}/>法官</b>
                        {#if m.event==='ballots' && Array.isArray(m.votes)}
                            <!-- Only set the initial state so new messages preserve the reader's choice. -->
                            <details {@attach details => { details.open = untrack(() => m.kind === 'exile'); }}>
                                <summary>{line.text}</summary>
                                {#each m.votes as v}
                                    <p>{seatName(v.seat)} → {v.submission==='cast' ? seatName(v.target) : v.submission==='pending' ? '未投' : '弃权'}（权重 {v.weight}）</p>
                                {/each}
                            </details>
                        {:else}{line.text}{/if}
                    {:else}
                        {const seat = $derived(senderSeat(m))}
                        <svg class="chat-avatar" viewBox="0 0 64 64" aria-hidden="true"><use href={playerAvatarHref(String(m.sender), m.avatar)}/></svg>
                        <div class="message-body">
                            <div class="byline"><strong>{person(m,m.sender)}</strong><span>{seat===null ? '观战' : seatName(seat)+'席'}</span></div>
                            <p>{m.text}</p>
                        </div>
                    {/if}
                </li>
            {:else}<li class="empty-chat">暂无消息</li>{/each}
        </ol>
        {#if !atBottom && counts[tab.key]>0}<button class="new-lines" onclick={bottom}>有新消息 ↓</button>{/if}
        <form class="composer" onsubmit={e=>{e.preventDefault();send();}}>
            <textarea bind:this={input} aria-label="发言内容" disabled={!writable} placeholder={audience+(writable ? '' : '　当前不可发言')} rows="2" value={drafts[tab.key]?.text ?? ''}
                oninput={e=>drafts[tab.key]={text:e.currentTarget.value}} onkeydown={e=>{if(e.key==='Enter' && !e.shiftKey && !e.isComposing){e.preventDefault();send();}}}></textarea>
            <nav bind:this={strip} class="chat-tabs framed-tabs" aria-label="聊天频道" onwheel={scrollTabs}>
                {#each tabs as t (t.key)}
                    <button type="button" title={t.label} data-chat-tab={t.key} aria-pressed={tab.key===t.key}
                        onmousedown={e=>{if (e.button===0 && document.activeElement===input) e.preventDefault();}}
                        onclick={e=>{select(t.key);e.currentTarget.focus({preventScroll:true});}}>
                        {#if t.decision}
                            协作 <bdi class="tab-title" dir="rtl">{t.decision}</bdi>
                        {:else}
                            {t.label}
                        {/if}
                        {#if counts[t.key]>0}<span class="chat-unread" aria-label={counts[t.key]+' 条未读'}>{counts[t.key]}</span>{/if}
                    </button>
                {/each}
            </nav>
            <button class="send" aria-label="发送发言" disabled={!writable || !chatText(drafts[tab.key]?.text)} aria-busy={!!action && !!session.game.sending[actionKey(action)]}><GameGlyph name="send" size={17}/>发送</button>
        </form>
    </div>
</section>
