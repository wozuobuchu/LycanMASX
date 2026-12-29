<script lang="ts">
    import { onDestroy } from 'svelte';
    import { t } from '../i18n/ui.ts';

    let dialog:HTMLDialogElement;
    let prompt=$state<()=>string>();
    let answer:((accepted:boolean)=>void)|undefined;
    export function ask(message:()=>string) {
        if (answer) return Promise.resolve(false);
        prompt=message;
        dialog.returnValue='';
        dialog.showModal();
        return new Promise<boolean>(resolve=>answer=resolve);
    }
    function finish(accepted:boolean) {
        answer?.(accepted);
        answer=undefined;
        prompt=undefined;
    }
    onDestroy(()=>finish(false));
</script>

<dialog bind:this={dialog} aria-labelledby="confirm-prompt" onclose={()=>finish(dialog.returnValue==='yes')}>
    <form method="dialog">
        <p id="confirm-prompt">{prompt?.()}</p>
        <button data-cancel class="action-button" value="no">{t('cancel')}</button>
        <button data-confirm class="action-button accent-button" value="yes">{t('confirm')}</button>
    </form>
</dialog>

<style>
    dialog {width:min(360px,100% - 24px); height:min(196px,100dvh - 16px); padding:16px; color:var(--ink);background:var(--panel);}
    form {margin:0;height:100%;display:grid;grid-template: minmax(0,1fr) 44px / repeat(2,minmax(0,1fr)); gap:12px;}
    p {margin:0;grid-column:1/-1;overflow:auto;overflow-wrap:anywhere;}
</style>
