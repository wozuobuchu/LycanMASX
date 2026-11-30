<script lang="ts">
    import type { GameTemplate } from '../data/templates';
    import { badgeExplosion } from '../data/sheriff-badge';
    import { ruleValueName } from './game-labels';
    import InfoCells from './InfoCells.svelte';

    let { template }: { template: GameTemplate } = $props();
    let cells = $derived([
        template.players + ' 席',
        ruleValueName(template.rules.victory),
        ...(template.deck.some(([role]) => role === 'cursed_fox') ? ['咒狐可截胜'] : []),
        template.rules.revealEliminatedRoles ? '出局亮牌' : '出局不亮牌',
        template.rules.sheriff ? '有警长' : '无警长',
        badgeExplosion.name + ' ' + badgeExplosion.modes[template.rules.sheriffBadgeExplosion],
    ]);
</script>

<InfoCells items={cells} label="房间规则" emphasizeFirst />
