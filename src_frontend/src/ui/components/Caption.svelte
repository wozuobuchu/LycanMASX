<script lang="ts">
    import { dictionaries, Language, type Message } from '../../i18n/index.ts';
    import { uiLanguage } from '../../i18n/ui.ts';

    import { fitCaption } from './fit-caption.ts';

    // The reference occupies normal flow at the current font, zoom and container width.
    // Translated ink cannot contribute intrinsic width or move a neighbouring hit target.
    type Props = { id:Message; value?:never; sample?:never } | { id?:never; value:string; sample:string };
    let { id, value, sample, wrap = false }: Props & {wrap?:boolean} = $props();
    const reference = dictionaries[Language.Simplified].messages;
    const content = $derived(id ? dictionaries[uiLanguage()].messages[id] : value!);
</script>

<bdi class={['caption-frame',{wrap}]} data-frame={id ? reference[id] : sample} title={content}>
    <bdi {@attach fitCaption(content)}>{content}</bdi>
</bdi>

<style>
    .caption-frame {
        display:inline-block; position:relative; max-inline-size:100%; min-inline-size:0;
        vertical-align:baseline; white-space:nowrap;
    }
    .wrap {white-space:normal;}
    :global(p) > .wrap:only-child,:global(dd) > .wrap:only-child {width:100%;}
    :global(button) > .caption-frame:only-child:not(.wrap) > bdi {inset-inline:-6px;text-align:center;}
    :global(.tool-rail) .caption-frame > bdi,:global(.ability) .caption-frame > bdi {inset-inline:-4px;text-align:center;}
    .caption-frame.wrap > bdi {overflow:auto; scrollbar-width:thin; text-overflow:clip;}
    .caption-frame::before {content:attr(data-frame) / ""; visibility:hidden;}
    .caption-frame > bdi {
        position:absolute; inset:0; overflow:hidden; text-overflow:ellipsis;
        white-space:inherit; text-align:inherit; overflow-wrap:anywhere;
    }
</style>
