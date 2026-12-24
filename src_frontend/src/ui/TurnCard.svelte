<script lang="ts">
    import { skillIndex } from './catalog.ts';
    import { tick } from 'svelte';
    import type { Action } from '../protocol/messages';
    import { actionKey } from '../protocol/actions';
    import { choices, seatList, skillName, sourceName } from './game-labels';
    import { TableTurn } from './table-turn.svelte';
    import type { HumanSession } from './session.svelte';
    import ActionReceipt from './ActionReceipt.svelte';
    import GameGlyph from './GameGlyph.svelte';
    let {turn,session,expired,openChat}:{turn:TableTurn;session:HumanSession;expired:boolean;openChat:()=>void}=$props();
    const a=$derived(turn.active), skip=$derived(turn.skip), args=$derived(turn.accept);
    const signup=$derived(a?.action==='sheriff_candidacy' && a.standing?.includes(true));
    const standing=$derived(signup ? session.game.pair?.self.current_game?.submitted.find(row=>row.action==='sheriff_candidacy')?.standing : undefined);
    const status=$derived(session.turnFeedback);
    const busy=$derived(!!status && ['queued','sending','checking'].includes(status.state) &&
        ((!!a && status.key===actionKey(a)) || (!!skip && status.key===actionKey(skip.action))));
    const blocked=$derived(expired || !session.game.online || busy);
    const confirmLabel=$derived(a?.action === 'end_speech' ? '前往发言' : a?.action === 'vote' ? '确认投票' :
        a?.action === 'decision' ? '确认答复' : signup ? '上警' : a?.action === 'sheriff_candidacy' ? '退水' : '确认使用');
    let sendingSide=$state<'skip'|'accept'>();
    let strip=$state<HTMLElement>();
    let description=$state<HTMLElement>();
    // A player may have scrolled past the receipt while checking a long list of targets.
    $effect(()=>{if (status && description) description.scrollTop=0;});
    function tabLabel(item:Action) {
        const label=turn.label(item);
        if (!item.skill || !turn.tasks.some(other=>other!==item && other.skill===item.skill)) return label;
        return label+' '+(item.source ? sourceName(item.source.origin)+' ' : '')+item.skill_instance_id;
    }
    function navigate(event:KeyboardEvent, index:number) {
        const items=turn.tasks, last=items.length-1;
        let next:number;
        switch(event.key) {
            case 'ArrowRight': next=(index+1)%items.length; break;
            case 'ArrowLeft': next=(index+last)%items.length; break;
            case 'Home': next=0; break;
            case 'End': next=last; break;
            default: return;
        }
        event.preventDefault();
        turn.open(items[next]);
        strip?.querySelectorAll<HTMLButtonElement>('[role=tab]')[next]?.focus({preventScroll:true});
    }
    $effect(()=>{
        const key=a && actionKey(a), list=strip;
        if (!list || !key) return;
        void tick().then(()=>{
            const tab=list.querySelector<HTMLElement>('[aria-selected=true]');
            if (!tab || tab.id!=='turn-tab-'+key) return;
            const item=tab.getBoundingClientRect(), view=list.getBoundingClientRect();
            if (item.left<view.left) list.scrollLeft+=item.left-view.left;
            else if (item.right>view.right) list.scrollLeft+=item.right-view.right;
        });
    });
    function decline() {
        if (!skip || blocked || standing===false || !turn.valid(skip.action,skip.args)) return;
        sendingSide='skip'; void session.game.act(skip.action,skip.args);
    }
    function accept() {
        if (!a || blocked || standing===true) return;
        if (a.action === 'end_speech') return openChat();
        if (args && turn.valid(a,args)) {sendingSide='accept'; void session.game.act(a,args);}
    }
</script>
{#if a}
<section class="turn-card" aria-label="本轮操作" data-action={a.action} data-skill={a.skill} data-decision={a.decision_id}>
    <span class="turn-caption">{busy ? '提交中' : standing!==undefined && !expired ? '已提交 · 可改选' : '轮到你行动'}</span>
    {#if turn.tasks.length>1}
        <div class="turn-tabs framed-tabs" role="tablist" aria-label="切换待办" bind:this={strip}>
            {#each turn.tasks as item,index (actionKey(item))}
                {const selected = $derived(actionKey(item)===actionKey(a))}
                <button role="tab" id={'turn-tab-'+actionKey(item)} aria-controls="turn-content" aria-selected={selected}
                    tabindex={selected ? 0 : -1} onclick={()=>turn.open(item)} onkeydown={event=>navigate(event,index)}>{tabLabel(item)}</button>
            {/each}
        </div>
    {:else}
        <strong class="turn-title">{turn.label(a)}</strong>
    {/if}
    <div id="turn-content" role={turn.tasks.length>1 ? 'tabpanel' : undefined}
        aria-labelledby={turn.tasks.length>1 ? 'turn-tab-'+actionKey(a) : undefined}>
    {#key actionKey(a)}
    <div class="turn-description" bind:this={description}>
    {#if status}
        <ActionReceipt session={session.game} label={busy && a.action==='sheriff_candidacy' && sendingSide ? (sendingSide==='skip' ? '不上警' : confirmLabel) : undefined}/>
    {/if}
    {#if !busy}
        {#if a.action === 'end_speech'}<p>在公开聊天中发言，讲完后点「结束发言」。</p>
        {:else if a.action === 'vote'}<p>点选一位候选成员，再确认投票。</p>
        {:else if standing!==undefined}
            <p role="status"><strong>{standing ? '已上警' : '已选择不上警'}</strong></p>
            <small>{expired ? '等待报名结束。' : standing ? '改为不上警也不能参与本轮警长投票。' : '收齐报名答复前可改选。'}</small>
        {:else if a.action === 'sheriff_candidacy'}<p>{signup ? '选择是否参加本轮警长竞选。' : '确认退出本轮警长竞选，退水后不能再参选。'}</p>
        {:else if a.action === 'decision' && a.target !== undefined}<p>受邀协助者 {seatList(a.helpers)}，请答复本次邀请。</p>
        {:else if a.action === 'pass'}<p>可以放弃本窗剩余行动。</p>
        {:else if a.action==='use_skill' && !a.max_targets}<p>{a.skill==='self_destruct' ? '确认自爆后将公开身份，立即打断当前流程。' : '此技能无需选择成员，可直接确认使用。'}</p>
        {:else if !a.max_targets}<p>{a.choices?.includes('clockwise') ? '选择方向后确认。' : '选择本次行动的答复。'}</p>{/if}
    {/if}
    {#if a.selected_skills}<div class="chips" aria-label="赠予技能">{#each [...a.selected_skills].sort(skillIndex.compare) as skill}<button aria-pressed={turn.skill===skill} onclick={()=>turn.chooseSkill(skill)}>{skillName(skill)}</button>{/each}</div>{/if}
    {#if a.choices?.includes('clockwise')}<div class="chips">{#each a.choices.filter(choice=>choice!=='reject') as choice}<button aria-pressed={turn.choice===choice} onclick={()=>turn.choose(choice)}>{choices[choice] ?? choice}</button>{/each}</div>{/if}
    {#if a.helper_count}<div class="chips"><button aria-pressed={!turn.pickingHelpers} onclick={()=>turn.pickGroup(false)}>选目标</button><button aria-pressed={turn.pickingHelpers} onclick={()=>turn.pickGroup(true)}>选协助者</button></div>{/if}
    {#if (a.action==='use_skill' || a.action==='decision') && a.max_targets}<p>请在成员区选择{a.min_targets===a.max_targets ? a.max_targets : (a.min_targets ?? 0)+'–'+a.max_targets}位目标{a.helper_count ? '，再选择协助者' : ''}。</p>{/if}
    {#if a.max_targets || a.action==='vote'}<small>{turn.pickingHelpers ? '勾选协助者' : '勾选目标'} {turn.pickingHelpers ? turn.helpers.length : turn.targets.length} / {turn.pickingHelpers ? a.helper_count : a.max_targets ?? 1}
        {#if turn.targets.length}　目标 {seatList(turn.targets)}{/if}{#if turn.helpers.length}　协助 {seatList(turn.helpers)}{/if}</small>{/if}
    </div>
    {/key}
    <div class={['turn-controls', { signup }]}>
        {#if a.action!=='sheriff_candidacy' || signup}
            <button data-skip aria-pressed={signup ? standing===false : undefined}
                disabled={blocked || standing===false || !skip || !turn.valid(skip.action,skip.args) || !!session.game.sending[actionKey(skip.action)]}
                aria-busy={busy && sendingSide==='skip'} onclick={decline}>
                <GameGlyph name={standing===false ? 'confirm' : 'skip'}/>{skip?.label ?? '跳过'}
            </button>
        {/if}
        <button class="accept" data-accept aria-pressed={signup ? standing===true : undefined}
            disabled={blocked || standing===true || (a.action!=='end_speech' && (!args || !turn.valid(a,args))) || !!session.game.sending[actionKey(a)]}
            aria-busy={busy && sendingSide==='accept'} onclick={accept}>
            <GameGlyph name={signup && standing!==true ? 'signup' : 'confirm'}/>{confirmLabel}
        </button>
    </div>
    </div>
</section>
{/if}
