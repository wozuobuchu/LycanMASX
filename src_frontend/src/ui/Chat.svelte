<script lang="ts">
    import { tick, untrack } from 'svelte';
    import { playerAvatarHref } from '../data/game-art';
    import type { Fields, Pair } from '../protocol/messages';
    import { actionKey, chatText } from '../protocol/actions';
    import { phaseNames, seatName, seatList, skillName, roleName } from './game-labels';
    import type { Session } from './session.svelte';
    import GameGlyph from './GameGlyph.svelte';
    let {session,pair,expired,visible,onClose,unread=$bindable(0)}:{session:Session;pair:Pair;expired:boolean;visible:boolean;onClose?:()=>void;unread?:number}=$props();
    let selected=$state('main'), drafts=$state<Record<string,string>>({}), seen=$state<Record<string,string>>({});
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
    const writable=$derived(!!action && self.chat[tab.channel]==='write' && !(expired && action.action==='game_chat') && session.online);
    const audience=$derived(!room.running ? '全房可见' : tab.key==='main' ? '公开发言' : tab.key==='faction' ? '仅互认狼队友可见' : tab.key==='spectator' ? '仅观战区可见' : '仅本组协助者可见');
    const system:Record<string,string>={member_joined:'加入了房间',member_left:'离开了房间',member_kicked:'已被移出',host_changed:'成为房主'};
    const judges=['window_opened','death','card_revealed','badge_changed','public_skill_used','ballots','vote_result','game_ended'];
    type Line={id:string;m:Fields;kind:'system'|'judge'|'chat'};
    const groups=$derived.by(()=>{
        const groups:Record<string,Line[]> = Object.fromEntries(tabs.map(t=>[t.key,[]]));
        function append(m:Fields,id:string,isPublic:boolean,idle=false) {
            const event=String(m.event);
            if(event==='chat') {
                const key=idle || (isPublic && m.channel==='game') ? 'main' : m.channel==='collaboration' ? 'invite/'+m.decision_id : String(m.channel);
                if ((idle || (isPublic ? m.channel==='game' : m.channel!=='game')) && groups[key]) groups[key].push({m,id,kind:'chat'});
            } else if(isPublic && (system[event] || judges.includes(event))) groups.main.push({m,id,kind:system[event] ? 'system' : 'judge'});
        }
        for(const row of session.history) append(row.event,row.stream+'/'+row.event.seq,row.stream==='public');
        if(!room.running) for(const m of session.messages) append(m,'room/'+m.local_index,true,true);
        return groups;
    });
    const lines=$derived(groups[tab.key] ?? []);
    const counts=$derived.by(()=>Object.fromEntries(tabs.map(t=>{
        const items=groups[t.key], read=seen[t.key], index=read===undefined ? -1 : items.findIndex(l=>l.id===read);
        return [t.key,items.length-index-1];
    })));
    $effect(()=>{unread=Object.values(counts).reduce((a,b)=>a+b,0);});
    function bottom() {if(box){box.scrollTop=box.scrollHeight;atBottom=true;}}
    function onScroll() {atBottom=box.scrollHeight-box.scrollTop-box.clientHeight<30;}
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
        const key=tab.key;
        if (visible) void tick().then(()=>{
            const current=strip?.querySelector<HTMLElement>('button[aria-pressed="true"]');
            if (!current || current.dataset.chatTab!==key) return;
            const item=current.getBoundingClientRect(), viewport=strip.getBoundingClientRect();
            if (item.left<viewport.left) strip.scrollLeft+=item.left-viewport.left;
            else if (item.right>viewport.right) strip.scrollLeft+=item.right-viewport.right;
        });
    });
    function select(key:string){selected=key;atBottom=true;void tick().then(bottom);}
    export async function focusPublic(){select('main');await tick();input?.focus();}
    const participants=$derived((room.current_game ?? room.last_result)?.participants ?? []);
    function senderSeat(m:Fields) {
        if (typeof m.seat==='number') return m.seat;
        if (m.local_index!==undefined) return null;
        return participants.find(p=>p.user_id===m.sender)?.seat ?? null;
    }
    function person(m:Fields,id:unknown) {
        return String(m.name ?? session.memberName(id) ?? room.members.find(p=>p.user_id===id)?.name ?? participants.find(p=>p.user_id===id)?.display_name ?? ('UID '+id));
    }
    function bulletin(m:Fields) {
        switch(m.event) {
            case 'window_opened': return (phaseNames[String(m.phase)] ?? m.phase)+(typeof m.speaker==='number' ? '，'+seatName(m.speaker)+'席发言' : '');
            case 'death': return seatName(m.seat)+'席出局';
            case 'card_revealed': return seatName(m.seat)+'席亮牌　'+roleName(m.role);
            case 'badge_changed': return m.holder==null ? '警徽已离席' : '警徽交给 '+seatName(m.holder)+'席';
            case 'public_skill_used': return seatName(m.actor)+'席发动'+skillName(m.skill)+(Array.isArray(m.targets)&&m.targets.length ? '　'+seatList(m.targets) : '');
            case 'ballots': return '公开票型';
            case 'game_ended':
                if (m.reason==='round_limit_draw') return '已达 64 回合，本局平局';
                return m.reason==='victory' ? '本局已分出胜负' : '本局已结束';
            default: return ({elected:'当选警长',exile_selected:'放逐候选',pk:'进入 PK',no_sheriff:'无警长',no_exile:'无人放逐'}[String(m.result)] ?? '投票裁定')+(Array.isArray(m.seats)&&m.seats.length ? '　'+seatList(m.seats) : '');
        }
    }
    async function send() {
        const key=tab.key,text=drafts[key] ?? '';
        if(!action || !writable || !chatText(text)) return;
        if(await session.act(action,{text}) && drafts[key]===text) drafts[key]='';
    }
</script>
<section class="chat-shell" aria-label="房间聊天">
    <header class="chat-heading">
        <nav bind:this={strip} class="chat-tabs" aria-label="聊天频道">
            {#each tabs as t (t.key)}
                <button data-chat-tab={t.key} aria-pressed={tab.key===t.key} onclick={()=>select(t.key)}>
                    {t.label}{#if counts[t.key]>0}<span class="chat-unread" aria-label={counts[t.key]+' 条未读'}>{counts[t.key]}</span>{/if}
                </button>
            {/each}
        </nav>
        {#if onClose}<button class="icon-button" aria-label="关闭聊天" onclick={onClose}><GameGlyph name="close"/></button>{/if}
    </header>
    <div class="conversation" data-channel={tab.channel} data-invite={tab.decision}>
        <ol class="chat-history" bind:this={box} onscroll={onScroll} aria-label={tab.label+'消息'}>
            {#each lines as line (line.id)}{@const m=line.m}
                <li class={line.kind} class:mine={line.kind==='chat' && m.sender===self.user_id} data-channel-kind={m.channel}>
                    {#if line.kind==='system'}{person(m,m.user_id)} {system[String(m.event)]}
                    {:else if line.kind==='judge'}<b><GameGlyph name="judge" size={14}/>法官</b>
                        {#if m.event==='ballots' && Array.isArray(m.votes)}<details><summary>公开票型</summary>{#each m.votes as v}<p>{seatName(v.seat)} → {v.submission==='cast' ? seatName(v.target) : v.submission==='pending' ? '未投' : '弃权'}（权重 {v.weight}）</p>{/each}</details>
                        {:else}{bulletin(m)}{/if}
                    {:else}{@const seat=senderSeat(m)}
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
        <form class="composer" onsubmit={e=>{e.preventDefault();void send();}}>
            <textarea bind:this={input} aria-label="发言内容" disabled={!writable} placeholder={audience+(writable ? '' : '　当前不可发言')} rows="2" value={drafts[tab.key] ?? ''}
                oninput={e=>drafts[tab.key]=e.currentTarget.value} onkeydown={e=>{if(e.key==='Enter' && !e.shiftKey && !e.isComposing){e.preventDefault();void send();}}}></textarea>
            <button class="send" aria-label="发送发言" disabled={!writable || !chatText(drafts[tab.key])} aria-busy={!!action && !!session.sending[actionKey(action)]}><GameGlyph name="send" size={17}/>发送</button>
        </form>
    </div>
</section>
