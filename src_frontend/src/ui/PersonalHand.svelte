<script lang="ts">
    import { defaultText as base, dictionaries, languages, translator } from '../i18n/index.ts';
    import Caption from './components/Caption.svelte';
    import { roles as roleSample, type RoleId as SampleRole } from '../data/catalog.ts';
    import { t } from '../i18n/ui.ts';
    import { cardBack, skillGlyph } from '../data/game-art';
    import { skillIndex, roles, type RoleId, passiveSkills } from './catalog.ts';
    import type { Pair, Action } from '../protocol/messages';
    import type { TableTurn } from './table-turn.svelte';
    import { turnLabel } from './table-turn.svelte';
    import { factions, referenceSeat, roleName, seatName, skillName, skillSamples, sourceName } from './game-labels';
    import GameGlyph from './GameGlyph.svelte';
    import SectionTitle from './components/SectionTitle.svelte';
    import { portraitTop } from './guide/palette';
    import RoleCardArt from './RoleCardArt.svelte';
    let {pair,turn,selectAction,expired,dealing}:{dealing:boolean;pair:Pair;turn:TableTurn;selectAction:(a:Action)=>void;expired:boolean}=$props();
    function tilt(e:PointerEvent & {currentTarget:HTMLElement}) {
        if(e.pointerType!=='mouse' || matchMedia('(prefers-reduced-motion:reduce)').matches) return;
        const el=e.currentTarget, box=el.getBoundingClientRect();
        el.style.setProperty('--yaw',((e.clientX-box.x)/box.width-.5)*15+'deg');
        el.style.setProperty('--pitch',(.5-(e.clientY-box.y)/box.height)*11+'deg');
    }
    const hand=$derived(pair.self.current_game);
    const known=$derived(hand && Object.hasOwn(roles,hand.role) ? hand.role as RoleId : undefined);
    const placeholder=$derived(pair.room.running ? 'spectator' : 'notDealt');
    const titles=$derived(languages.map(lang=>known ? dictionaries[lang].roleText[known].name : dictionaries[lang].messages[placeholder]));
    const seatSamples=$derived.by(()=>{
        if (hand) return base('seat',{seat:referenceSeat(hand.seat),faction:roleSample[hand.role as SampleRole]?.faction ?? base('village')});
        if (pair.self.seat===null) return base('spectating');
        return languages.map(lang=>{
            const text=translator(lang);
            return text('fullSeat',{seat:seatName(pair.self.seat,text)});
        });
    });
    const held=$derived(Array.isArray(hand?.skills) ? [...hand.skills].sort((a,b) => skillIndex.compare(a.skill,b.skill)) : []);
    const campaign=$derived(turn.tasks.find(a=>a.action==='sheriff_candidacy'));
</script>
<section class="personal-sheet" aria-label={t('myCard')} style:--portrait-top={known ? portraitTop(known) : 0} data-hand={hand?.role} data-faction={hand ? String(hand.faction) : undefined}>
    <h2><Caption id="myHand"/></h2>
    <div class={['personal-art', { dealing: dealing && !!hand }]} role="presentation" onpointermove={tilt}>{#if known}<RoleCardArt role={known} bust emblemFallback/>
        {#if dealing}<img class="deal-back" src={cardBack} alt=""/>{/if}
        {:else}<img src={cardBack} alt={t('undealtCard')}/>{/if}</div>
    <div class="identity-copy">
    <SectionTitle sample={titles} title={hand ? roleName(hand.role) : t(placeholder)} english={hand ? 'CHARACTER' : 'TABLE'} level="h3"/>
    <small><Caption value={hand ? t('seat', {seat:seatName(hand.seat), faction:factions[String(hand.faction)] ?? hand.faction}) : pair.self.seat===null ? t('spectating') : t('fullSeat', {seat:seatName(pair.self.seat)})}
        sample={seatSamples}/></small>
    {#if hand?.dealt_role && hand.dealt_role!==hand.role}<small><Caption value={t('initialRole', {role:roleName(hand.dealt_role)})} sample={base('initialRole',{role:roleSample[hand.dealt_role as SampleRole]?.name ?? hand.dealt_role})}/></small>{/if}
    </div>
    {#if hand}
        <section class="personal-tools"><h3>{t('actions')}</h3>
            {#each held as s}
                {const a = $derived(turn.tasks.find(t=>t.skill_instance_id===s.skill_instance_id && t.skill===s.skill))}
                {#if a || !passiveSkills.has(s.skill)}
                    <button class="ability" data-ability={s.skill} disabled={!a || expired} aria-pressed={a ? turn.isActive(a) : undefined} onclick={()=>a && selectAction(a)}
                        title={t('id', {origin:sourceName(s.source?.origin), uses:s.remaining==null ? t('unlimited') : t('left', {count:s.remaining}), id:s.skill_instance_id})}>
                        <GameGlyph name={skillGlyph(s.skill)}/><Caption value={skillName(s.skill)} sample={skillSamples(s.skill)}/>{#if s.remaining!=null}<small>×{s.remaining}</small>{/if}</button>
                {/if}
            {/each}
            {#if pair.room.configuration.rules.sheriff && (campaign || pair.room.current_game?.candidates?.includes(hand.seat) || pair.room.current_game?.phase==='sheriff_signup')}
                {const signup = $derived(campaign ? campaign.standing?.includes(true) : pair.room.current_game?.phase==='sheriff_signup')}
                {const label = $derived(campaign ? turnLabel(campaign) : signup ? t('runForSheriff') : t('withdraw'))}
                <button class="ability" aria-label={label} title={label} disabled={!campaign || expired} aria-pressed={campaign ? turn.isActive(campaign) : undefined} onclick={()=>campaign && selectAction(campaign)}>
                    <GameGlyph name={signup ? 'signup' : 'withdraw'}/>
                    <Caption widest id={signup ? 'runForSheriffShort' : 'withdrawShort'}/>
                </button>
            {/if}
            {#if !held.length && !campaign}<small><Caption id="noActiveSkills"/></small>{/if}
        </section>
    {/if}
</section>

<style>
    img.deal-back {visibility:hidden;}
    @media(prefers-reduced-motion:no-preference) {
        .dealing :global(.role-art),img.deal-back {backface-visibility:hidden; animation:face 1.4s cubic-bezier(.18,.74,.28,1) both;}
        img.deal-back {visibility:visible; animation-name:back;}
        @keyframes face {0%,28%{transform:rotateY(-180deg) scale(.76);}100%{transform:rotateY(0) scale(1);}}
        @keyframes back {0%{transform:translateX(28%) rotate(20deg) scale(.45);opacity:0;}28%{transform:rotateY(0) scale(.76);}100%{transform:rotateY(180deg) scale(1);}}
    }
</style>
