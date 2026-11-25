<script lang="ts">
    import type { GameTemplate } from '../data/templates';
    import InfoCells from './InfoCells.svelte';

    let { template }: { template: GameTemplate } = $props();
    let cells = $derived([
        template.players + ' 席',
        template.rules.revealEliminatedRoles ? '出局亮牌' : '出局不亮牌',
        template.rules.sheriff ? '有警长' : '无警长',
    ]);
</script>

<InfoCells items={cells} label="房间规则" emphasizeFirst />
