<script lang="ts">
    import { dictionaries, Language, languages, type Message } from '../../i18n/index.ts';
    import { uiLanguage } from '../../i18n/ui.ts';

    import { fitCaption } from './fit-caption.ts';

    // The reference occupies normal flow at the current font, zoom and container width.
    // Translated ink cannot contribute intrinsic width or move a neighbouring hit target.
    type Props = { id:Message; value?:never; sample?:never; fixed?:boolean }
        | { id?:never; value:string; sample:string | string[]; fixed?:false }
        | { id?:never; value:string; sample?:never; fixed:true };
    let { id, value, sample, wrap = false, fixed = false, widest = false }: Props & {wrap?:boolean; widest?:boolean} = $props();
    const reference = dictionaries[Language.Simplified].messages;
    const content = $derived(id ? dictionaries[uiLanguage()].messages[id] : value!);
    const frame = $derived(id ? reference[id] : sample);
    const samples = $derived(id && widest ? languages.map(lang => dictionaries[lang].messages[id]) : Array.isArray(sample) ? sample : undefined);
</script>

<bdi class={['caption-frame',{wrap,fixed, widest:!!samples}]} data-frame={fixed || samples ? undefined : frame} title={content}>
    {#if samples}
        {#each samples as text,i}<i aria-hidden="true" lang={languages[i]} data-sample={text}></i>{/each}
    {/if}<bdi {@attach (fixed || samples) && wrap ? undefined : fitCaption(content)}>{content}</bdi>
</bdi>

<style>
    .caption-frame {
        display:inline-block; position:relative; max-inline-size:100%; min-inline-size:0;
        vertical-align:baseline; white-space:nowrap;
    }
    .wrap {white-space:normal;}
    :global(p) > .wrap:only-child,:global(dd) > .wrap:only-child {width:100%;}
    :global(button) > .caption-frame > bdi {align-content:center;}
    :global(button) > .caption-frame:only-child:not(.wrap,.fixed) > bdi {inset-inline:-6px;text-align:center;}
    :global(.ability) .caption-frame > bdi {inset-inline:-4px;text-align:center;}
    /* Reuse the gap after the glyph and the button padding without widening the hit area. */
    :global(.turn-controls) .caption-frame > bdi {inset-inline:-5px -9px;text-align:center;}
    :global(.turn-controls button:only-child) .caption-frame > bdi {inset-inline-end:-19px;}
    @container table (width < 900px) {
        :global(.turn-controls button:only-child) .caption-frame > bdi {inset-inline-end:-23px;}
    }
    .caption-frame.wrap:not(.fixed,.widest) > bdi {overflow:auto; scrollbar-width:thin; text-overflow:clip;}
    .caption-frame[data-frame]::before {content:attr(data-frame) / ""; visibility:hidden;}
    /* Superimposed translations reserve the widest label or the tallest wrapped paragraph. */
    .caption-frame.widest {display:inline-grid; grid-template-columns:minmax(0,1fr);}
    .widest > i {grid-area:1/1; min-width:0; overflow:clip; visibility:hidden; font:inherit; overflow-wrap:anywhere;}
    .widest > i::before {content:attr(data-sample) / "";}
    .caption-frame > bdi {
        /* Anchor scrolling to the stable frame, never to a translated line of text. */
        overflow-anchor:none;
        position:absolute; inset:0; overflow:hidden; text-overflow:ellipsis;
        white-space:inherit; text-align:inherit; overflow-wrap:anywhere;
    }
    /* Headings with a known column share a line budget across translations. */
    .caption-frame.fixed {display:block; inline-size:100%; block-size:var(--caption-height,1lh);}
    .caption-frame.fixed.wrap > bdi {align-content:center; text-wrap:balance; overflow:clip; text-overflow:clip;}
</style>
