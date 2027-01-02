<script lang="ts">
    import { defaultText as base, languages, translator } from '../i18n/index.ts';
    import Caption from './components/Caption.svelte';
    import { t, uiLanguage } from '../i18n/ui.ts';
    import { skillIndex } from './catalog.ts';
    import { tick } from 'svelte';
    import type { Action } from '../protocol/messages';
    import { actionKey } from '../protocol/actions';
    import { choices, seatList, skillName, skillSamples, sourceName } from './game-labels';
    import { TableTurn } from './table-turn.svelte';
    import { knowledgeText } from './judge-events.ts';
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
    const confirmLabel=$derived(a?.action === 'end_speech' ? t('speak') : a?.action === 'vote' ? t('confirmVote') :
        a?.action === 'decision' ? t(turn.decision?.accept ?? 'reply') : signup ? t('run') : a?.action === 'sheriff_candidacy' ? t('withdraw') : t('use'));
    let sendingSide=$state<'skip'|'accept'>();
    let strip=$state<HTMLElement>();
    let description=$state<HTMLElement>();
    // A player may have scrolled past the receipt while checking a long list of targets.
    $effect(()=>{if (status && description) description.scrollTop=0;});
    function tabLabel(item:Action, language=uiLanguage()) {
        const label=turn.label(item,language);
        if (!item.skill || !turn.tasks.some(other=>other!==item && other.skill===item.skill)) return label;
        return label+' '+(item.source ? sourceName(item.source.origin,translator(language))+' ' : '')+item.skill_instance_id;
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
<section class="turn-card" aria-label={t('thisTurn')} data-action={a.action} data-skill={a.skill} data-decision={a.decision_id}>
    <span class="turn-caption"><Caption widest id={busy ? 'sending' : standing!==undefined && !expired ? 'sentEditable' : 'yourTurn'}/></span>
    {#if turn.tasks.length>1}
        <div class="turn-tabs framed-tabs" role="tablist" aria-label={t('switchTask')} bind:this={strip}>
            {#each turn.tasks as item,index (actionKey(item))}
                {const selected = $derived(actionKey(item)===actionKey(a))}
                {const label = $derived(tabLabel(item))}
                <button role="tab" id={'turn-tab-'+actionKey(item)} aria-controls="turn-content" aria-selected={selected}
                    aria-label={label} title={label} tabindex={selected ? 0 : -1} onclick={()=>turn.open(item)} onkeydown={event=>navigate(event,index)}>
                    {#if item.action==='sheriff_candidacy'}
                        <Caption widest id={item.standing?.includes(true) ? 'runForSheriffShort' : 'withdrawShort'}/>
                    {:else}
                        <Caption value={label} sample={languages.map(lang=>tabLabel(item,lang))}/>
                    {/if}
                </button>
            {/each}
        </div>
    {:else}
        <strong class="turn-title"><Caption fixed value={turn.label(a)}/></strong>
    {/if}
    <div id="turn-content" role={turn.tasks.length>1 ? 'tabpanel' : undefined}
        aria-labelledby={turn.tasks.length>1 ? 'turn-tab-'+actionKey(a) : undefined}>
    {#key actionKey(a)}
    <div class="turn-description" bind:this={description}>
    {#if status}
        <ActionReceipt session={session.game} label={busy && a.action==='sheriff_candidacy' && sendingSide ? (sendingSide==='skip' ? t('decline') : confirmLabel) : undefined}/>
    {/if}
    {#if !busy}
        {#if a.action === 'end_speech'}<p><Caption id="speakInPublicChatThen" wrap/></p>
        {:else if a.action === 'vote'}<p><Caption id="chooseACandidateAndConfirm" wrap/></p>
        {:else if standing!==undefined}
            <p role="status"><strong><Caption id={standing ? 'running' : 'declined'}/></strong></p>
            <small><Caption wrap id={expired ? 'waitingForSignupToClose' : standing ? 'withdrawalWillNotRestoreYour' : 'youMayChangeBeforeAll'}/></small>
        {:else if a.action === 'sheriff_candidacy'}<p><Caption id={signup ? 'runForSheriffThisRound' : 'withdrawPermanentlyFromThisElection'} wrap/></p>
        {:else if turn.invitation}<p>{t('helperRespondToThisInvitation', {helpers:seatList(a.helpers)})}</p>
        {:else if turn.decision && a.choices?.includes('accept')}
            {#if turn.dream}<p><strong>{knowledgeText(turn.dream)}</strong></p>{/if}
            <p><Caption id={turn.decision.hint} wrap/></p>
        {:else if turn.dayGuard}<p><Caption id="dayGuardTask" wrap/></p>
        {:else if a.action === 'pass'}<p><Caption id="youMayPassRemainingActions" wrap/></p>
        {:else if a.action==='use_skill' && !a.max_targets}<p><Caption id={a.skill==='self_destruct' ? 'explodingRevealsYouAndInterrupts' : 'noTargetNeededConfirmTo'} wrap/></p>
        {:else if !a.max_targets}<p><Caption id={a.choices?.includes('clockwise') ? 'chooseDirectionAndConfirm' : 'chooseAResponse'} wrap/></p>{/if}
    {/if}
    {#if a.selected_skills}
        <div class="chips" aria-label={t('giftSkill')}>
            {#each [...a.selected_skills].sort(skillIndex.compare) as skill}
                <button aria-pressed={turn.skill===skill} onclick={()=>turn.chooseSkill(skill)}>
                    <Caption value={skillName(skill)} sample={skillSamples(skill)}/>
                </button>
            {/each}
        </div>
    {/if}
    {#if a.choices?.includes('clockwise')}
        <div class="chips">
            {#each a.choices.filter(choice=>choice!=='reject') as choice}
                {const label = $derived(choices[choice] ?? choice)}
                <button aria-pressed={turn.choice===choice} aria-label={label} title={label} onclick={()=>turn.choose(choice)}>
                    {#if choice==='clockwise' || choice==='counterclockwise'}
                        <Caption id={choice==='clockwise' ? 'clockwiseShort' : 'counterclockwiseShort'}/>
                    {:else}{label}{/if}
                </button>
            {/each}
        </div>
    {/if}
    {#if a.helper_count}
        <div class="chips">
            <button aria-pressed={!turn.pickingHelpers} onclick={()=>turn.pickGroup(false)}><Caption id="targets"/></button>
            <button aria-pressed={turn.pickingHelpers} onclick={()=>turn.pickGroup(true)}><Caption id="helpers"/></button>
        </div>
    {/if}
    {#if (a.action==='use_skill' || a.action==='decision') && a.max_targets}<p>{t('pickCount', {count:a.min_targets===a.max_targets ? a.max_targets : (a.min_targets ?? 0)+'–'+a.max_targets, helpers:a.helper_count ? t('thenHelpers') : ''})}</p>{/if}
    {#if a.max_targets || a.action==='vote'}<small>{turn.pickingHelpers ? t('pickHelpers') : t('pickTargets')} {turn.pickingHelpers ? turn.helpers.length : turn.targets.length} / {turn.pickingHelpers ? a.helper_count : a.max_targets ?? 1}
        {#if turn.targets.length}　{t('target', {seats:seatList(turn.targets)})}{/if}{#if turn.helpers.length}　{t('helperCount', {helpers:seatList(turn.helpers)})}{/if}</small>{/if}
    </div>
    {/key}
    <div class={['turn-controls', { signup }]}>
        {#if a.action!=='sheriff_candidacy' || signup}
            <button data-skip aria-pressed={signup ? standing===false : undefined}
                disabled={blocked || standing===false || !skip || !turn.valid(skip.action,skip.args) || !!session.game.sending[actionKey(skip.action)]}
                aria-busy={busy && sendingSide==='skip'} aria-label={skip?.label} title={skip?.label} onclick={decline}>
                <GameGlyph name={standing===false ? 'confirm' : 'skip'}/>
                {#if turn.invitation}<Caption id="declineInviteShort"/>
                {:else}<Caption value={skip?.label ?? t('skip')} sample={base(skip?.action.action==='pass' ? 'passActions' : skip?.action.action==='end_speech' ? 'endTalk' : signup ? 'decline' : 'skip')}/>{/if}
            </button>
        {/if}
        <button class="accept accent-button" data-accept aria-pressed={signup ? standing===true : undefined}
            disabled={blocked || standing===true || (a.action!=='end_speech' && (!args || !turn.valid(a,args))) || !!session.game.sending[actionKey(a)]}
            aria-busy={busy && sendingSide==='accept'} aria-label={confirmLabel} title={confirmLabel} onclick={accept}>
            <GameGlyph name={signup && standing!==true ? 'signup' : 'confirm'}/>
            <Caption value={confirmLabel} sample={base(a.action==='sheriff_candidacy' ? 'run' : 'use')}/>
        </button>
    </div>
    </div>
</section>
{/if}
