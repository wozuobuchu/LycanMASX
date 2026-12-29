<script lang="ts">
    import { defaultText as base } from '../i18n/index.ts';
    import Caption from './components/Caption.svelte';
    import { t } from '../i18n/ui.ts';
    import ArchiveScene from './scenes/ArchiveScene.svelte';
    import SectionTitle from './components/SectionTitle.svelte';
    import Icon from './Icon.svelte';
    let { backHref, inRoom }: { backHref: string; inRoom: boolean } = $props();
</script>

<section class="page-heading"><SectionTitle sample={base('replay')} title={t('replay')} english="REPLAY" level="h1"/></section>
<section class="empty-state">
    <ArchiveScene view="replay"/>
    <span class="empty-symbol"><Icon name="replay" /></span>
    <h2><Caption id="recordings"/></h2>
    <p><Caption id="onlinePlayRecordsWhatYour" wrap/></p>
    <a class="primary cut" href={backHref}><Caption id={inRoom ? 'toTable':'toLobby'}/> <Icon name="forward" /></a>
</section>

<style>
    .empty-state {
        min-height:clamp(300px,49dvh,560px); display:grid; justify-items:start; align-content:center; padding:clamp(18px,5vw,78px);
        text-align:left; position:relative; isolation:isolate; background:var(--panel);
        border-block:1px solid var(--hairline); clip-path:polygon(0 0,100% 0,100% calc(100% - 28px),calc(100% - 28px) 100%,0 100%);
    }
    .empty-state p {max-width:26em; color:var(--ink);}
    .empty-state .primary {padding-inline:20px;}
    .empty-symbol {color:var(--accent);}
    .empty-state::before {content:'';position:absolute;inset:0;z-index:-1;background:var(--illustration-glass);}
    @media(max-width:600px){.empty-state::before {background:var(--sheet);}}
</style>
