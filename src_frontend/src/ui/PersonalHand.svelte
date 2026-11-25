<script lang="ts">
    import { cardBack, skillGlyph } from '../data/game-art';
    import { roles, type RoleId } from '../data/roles';
    import { skills, type SkillId } from '../data/skills';
    import type { Fields, Pair, Action } from '../protocol/messages';
    import type { TableTurn } from './table-turn.svelte';
    import { turnLabel } from './table-turn.svelte';
    import { factions, roleName, seatList, seatName, skillName, sourceName, actions, choices } from './game-labels';
    import GameGlyph from './GameGlyph.svelte';
    import RoleCardArt from './RoleCardArt.svelte';
    let {pair,turn,toggle,expired}:{pair:Pair;turn:TableTurn;toggle:(a:Action)=>void;expired:boolean}=$props();
    const hand=$derived(pair.self.current_game);
    const held=$derived(Array.isArray(hand?.skills) ? hand.skills : []);
    const campaign=$derived(turn.tasks.find(a=>a.action==='sheriff_candidacy'));
    function knowledge(k:Fields) {
        return seatName(k.target)+(k.role ? ' 为'+roleName(k.role) : k.faction ? ' 为'+(factions[String(k.faction)] ?? k.faction)+'阵营' :
            ' 与'+seatName(k.paired_target)+(k.contains_wolf ? ' 中有狼' : ' 中无狼'));
    }
</script>
<section class="personal-sheet" aria-label="个人牌面" data-hand={hand?.role} data-faction={hand ? String(hand.faction) : undefined}>
    <h2>我的底牌</h2>
    <div class="personal-art">{#if hand && Object.hasOwn(roles,hand.role)}<RoleCardArt role={hand.role as RoleId}/>
        {:else}<img src={cardBack} alt="未发放的底牌"/>{/if}</div>
    <strong>{hand ? roleName(hand.role) : pair.room.running ? '观战席' : '尚未发牌'}</strong>
    <small>{hand ? seatName(hand.seat)+'席　'+(factions[String(hand.faction)] ?? hand.faction)+'阵营' : pair.self.seat===null ? '当前在观战席' : seatName(pair.self.seat)+'席'}</small>
    {#if hand?.dealt_role && hand.dealt_role!==hand.role}<small>初始身份　{roleName(hand.dealt_role)}</small>{/if}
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
        <details class="knowledge"><summary>私有知识 <span>{hand.knowledge?.length ?? 0}</span></summary>
            {#if Array.isArray(hand.known_wolves) && hand.known_wolves.length}<p>已知狼人　{seatList(hand.known_wolves)}</p>{/if}
            {#if Array.isArray(hand.mutual_wolves) && hand.mutual_wolves.length}<p>互认狼人　{seatList(hand.mutual_wolves)}</p>{/if}
            {#if typeof hand.idol==='number'}<p>崇拜目标　{seatName(hand.idol)}</p>{/if}
            {#if typeof hand.copy_source==='number'}<p>模仿来源　{seatName(hand.copy_source)}</p>{/if}
            {#if 'team_attack_target' in hand}<p>团队刀口　{seatName(hand.team_attack_target)}</p>{/if}
            {#if Array.isArray(hand.rescue_targets)}<p>可救目标　{seatList(hand.rescue_targets)}</p>{/if}
            {#if Array.isArray(hand.wolf_attack_votes)}{#each hand.wolf_attack_votes as vote}<p>队友狼刀　{seatName(vote.seat)} → {seatName(vote.target)}</p>{/each}{/if}
            {#if hand.knowledge?.length}<ol>{#each hand.knowledge as k}<li>{knowledge(k)}</li>{/each}</ol>{:else}<small>暂无查验记录</small>{/if}
        </details>
        {#if hand.submitted?.length}<details class="knowledge"><summary>本窗已提交</summary>{#each hand.submitted as s}
            <p>{s.skill ? skillName(s.skill) : actions[String(s.action)] ?? s.action}
            {s.target !== undefined ? s.target===null ? '弃权' : seatName(s.target) : Array.isArray(s.targets) ? seatList(s.targets) : ''}
            {typeof s.standing==='boolean' ? s.standing ? '已参选' : '未参选' : ''}
            {typeof s.choice==='string' ? choices[s.choice] ?? s.choice : ''}
            {s.decision_id !== undefined ? '邀请 '+s.decision_id : ''}</p>{/each}</details>{/if}
    {/if}
</section>
