<script lang="ts">
    import { cardBack, skillGlyph } from '../data/game-art';
    import { roles, type RoleId, skills, type SkillId } from '../data/catalog';
    import type { Pair, Action } from '../protocol/messages';
    import type { TableTurn } from './table-turn.svelte';
    import { turnLabel } from './table-turn.svelte';
    import { factions, roleName, seatList, seatName, skillName, sourceName, actions, choices } from './game-labels';
    import GameGlyph from './GameGlyph.svelte';
    import SectionTitle from './components/SectionTitle.svelte';
    import { roleTone, eyes } from './guide/palette';
    import RoleCardArt from './RoleCardArt.svelte';
    let {pair,turn,toggle,expired,dealing}:{dealing:boolean;pair:Pair;turn:TableTurn;toggle:(a:Action)=>void;expired:boolean}=$props();
    function tilt(e:PointerEvent & {currentTarget:HTMLElement}) {
        if(e.pointerType!=='mouse' || matchMedia('(prefers-reduced-motion:reduce)').matches) return;
        const el=e.currentTarget, box=el.getBoundingClientRect();
        el.style.setProperty('--yaw',((e.clientX-box.x)/box.width-.5)*15+'deg');
        el.style.setProperty('--pitch',(.5-(e.clientY-box.y)/box.height)*11+'deg');
    }
    const hand=$derived(pair.self.current_game);
    const known=$derived(hand && Object.hasOwn(roles,hand.role) ? hand.role as RoleId : undefined);
    const focus=$derived(known && eyes[known.replace(/^awakened_/,'') as RoleId]);
    const held=$derived(Array.isArray(hand?.skills) ? hand.skills : []);
    const campaign=$derived(turn.tasks.find(a=>a.action==='sheriff_candidacy'));
</script>
<section class="personal-sheet" aria-label="个人牌面" style:--tint={known ? roleTone[known] : undefined} style:--gaze={focus ? focus[1]+'%' : '35%'} data-hand={hand?.role} data-faction={hand ? String(hand.faction) : undefined}>
    <h2>我的底牌</h2>
    <div class="personal-art" role="presentation" onpointermove={tilt} class:dealing={dealing && !!hand}>{#if hand && Object.hasOwn(roles,hand.role)}<RoleCardArt role={hand.role as RoleId} bust emblemFallback/>
        {#if dealing}<img class="deal-back" src={cardBack} alt=""/>{/if}
        {:else}<img src={cardBack} alt="未发放的底牌"/>{/if}</div>
    <div class="identity-copy">
    <SectionTitle title={hand ? roleName(hand.role) : pair.room.running ? '观战席' : '尚未发牌'} english={hand ? 'CHARACTER' : 'TABLE'} level="h3"/>
    <small>{hand ? seatName(hand.seat)+'席　'+(factions[String(hand.faction)] ?? hand.faction)+'阵营' : pair.self.seat===null ? '当前在观战席' : seatName(pair.self.seat)+'席'}</small>
    {#if hand?.dealt_role && hand.dealt_role!==hand.role}<small>初始身份　{roleName(hand.dealt_role)}</small>{/if}
    </div>
    {#if hand}
        <section class="personal-tools"><h3>我的行动</h3>
            {#each held as s}
                {@const a=turn.tasks.find(t=>t.skill_instance_id===s.skill_instance_id && t.skill===s.skill)}
                {#if a || skills[s.skill as SkillId]?.trigger!=='自动触发'}
                    <button class="ability" data-ability={s.skill} disabled={!a || expired} aria-expanded={a ? turn.expanded(a) : undefined} onclick={()=>a && toggle(a)}
                        title={sourceName(s.source?.origin)+'　'+(s.remaining==null ? '不限次数' : '剩余 '+s.remaining)+'　实例 '+s.skill_instance_id}>
                        <GameGlyph name={skillGlyph(s.skill)}/>{skillName(s.skill)}{#if s.remaining!=null}<small>×{s.remaining}</small>{/if}</button>
                {/if}
            {/each}
            {#if pair.room.configuration.rules.sheriff && (campaign || pair.room.current_game?.candidates?.includes(hand.seat) || pair.room.current_game?.phase==='sheriff_signup')}
                <button class="ability" disabled={!campaign || expired} aria-expanded={campaign ? turn.expanded(campaign) : undefined} onclick={()=>campaign && toggle(campaign)}>
                    <GameGlyph name={campaign?.standing?.includes(true) || pair.room.current_game?.phase==='sheriff_signup' ? 'signup' : 'withdraw'}/>
                    {campaign ? turnLabel(campaign) : pair.room.current_game?.phase==='sheriff_signup' ? '竞选警长' : '退水'}</button>
            {/if}
            {#if !held.length && !campaign}<small>当前没有主动技能</small>{/if}
        </section>
        {#if hand.submitted?.length}<details class="submitted"><summary>本窗已提交</summary>{#each hand.submitted as s}
            <p>{s.skill ? skillName(s.skill) : actions[String(s.action)] ?? s.action}
            {s.target !== undefined ? s.target===null ? '弃权' : seatName(s.target) : Array.isArray(s.targets) ? seatList(s.targets) : ''}
            {typeof s.standing==='boolean' ? s.standing ? '已参选' : '未参选' : ''}
            {typeof s.choice==='string' ? choices[s.choice] ?? s.choice : ''}
            {s.decision_id !== undefined ? '邀请 '+s.decision_id : ''}</p>{/each}</details>{/if}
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
