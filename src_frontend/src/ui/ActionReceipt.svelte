<script lang="ts">
    import Caption from './components/Caption.svelte';
    import { getConfirm } from './overlays';
    const confirmAction=getConfirm();
    import { localized, t } from '../i18n/ui.ts';
import { reason } from './session-errors';
import type { GameSession } from '../session/game-session.svelte';
import { actions } from './game-labels';
let {session,label}:{session:GameSession;label?:string}=$props();
const statuses=localized({queued:'queued', sending:'awaitingReply', checking:'verify', accepted:'sent', signup_closed:'previousCandidacyRetained', speech_ended:'speechClosed', skill_reopened:'skillChoiceExpired', vote_reopened:'voteExpiredVoteAgain', action_invalidated:'actionExpiredYouMayContinue', failed:'sendFailed', unknown:'unconfirmed'});
</script>
{#if session.actionStatus}
    {const status = $derived(session.actionStatus)}
    <div class="turn-receipt" role="status" data-submit-state={status.state}>{label ?? actions[status.key.split('/')[0]] ?? t('action')} · {statuses[status.state]}
        {status.code && status.code !== 'unconfirmed' ? ' '+reason(status.code) : ''}
        {#if status.state === 'unknown' && session.queue?.hasPending}
            <button onclick={()=>session.queue?.verify()}><Caption id="recheck"/></button>
            <button onclick={async ()=>{
                const pending=session.actionStatus;
                if (await confirmAction(()=>t('stillUnconfirmedStopCheckingAnd')) && pending===session.actionStatus) session.queue?.dismiss();
            }}><Caption id="stopCheck"/></button>
        {/if}
    </div>
{/if}
