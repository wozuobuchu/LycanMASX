<script lang="ts">
    import { dictionaries } from '../../i18n/index.ts';
    import { uiLanguage } from '../../i18n/ui.ts';

    let {seat,speaker=false}:{seat:number; speaker?:boolean}=$props();
    // The digits and unit have different type sizes. Let the translation place the unit.
    const [prefix,suffix]=$derived(dictionaries[uiLanguage()].messages.seatBadge.split('{seat}'));
</script>

<span class={{speaker}} data-prefix={prefix || undefined} data-suffix={suffix || undefined}><em>{String(seat).padStart(2,'0')}</em></span>

<style>
    em {display:contents;font:italic 600 clamp(19px,10cqw,28px)/1 Georgia,serif;}
    .speaker em {font:inherit;}
    /* Reserve the same one-character width on either side of the digits. */
    span::before,span::after {display:inline-block;width:1em;text-align:center;}
    [data-prefix]::before {content:attr(data-prefix);margin-right:var(--gap,4px);}
    [data-suffix]::after {content:attr(data-suffix);margin-left:var(--gap,4px);}
    .speaker::before,.speaker::after {--gap:.28em;font:700 clamp(10px,min(2.6cqw,13cqh),16px)/1 var(--title-font);}
    @container speaker (width < 270px) {
        .speaker::before,.speaker::after {display:none;}
    }
</style>
