<script lang="ts">
import { type Session, reason } from './session.svelte';
import { actions } from './game-labels';
let {session}:{session:Session}=$props();
const statuses={queued:'等待发送',sending:'等待回执',checking:'核对结果',accepted:'已提交',speech_ended:'发言窗口已结束',failed:'提交失败',unknown:'结果未确认'};
</script>
{#if session.actionStatus}
    {@const status = session.actionStatus}
    <div class="turn-receipt" role="status" data-submit-state={status.state}>{actions[status.key.split('/')[0]] ?? '操作'} {statuses[status.state]}
        {status.code && status.code !== 'unconfirmed' ? ' '+reason(new Error(status.code)) : ''}
        {#if status.state === 'unknown' && session.queue?.hasPending}
            <button onclick={()=>session.queue?.verify()}>重新核对</button>
            <button onclick={()=>{if (confirm('结果仍未确认。结束核对并恢复其他操作？')) session.queue?.dismiss();}}>结束核对</button>
        {/if}
    </div>
{/if}
