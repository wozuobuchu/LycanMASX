<script lang="ts">
import { reason } from './session-errors';
import type { GameSession } from '../session/game-session.svelte';
import { actions } from './game-labels';
let {session,label}:{session:GameSession;label?:string}=$props();
const statuses={queued:'等待发送',sending:'等待回执',checking:'核对结果',accepted:'已提交',signup_closed:'已保留原报名选择',speech_ended:'发言窗口已结束',skill_reopened:'原技能选择已失效',vote_reopened:'原投票目标已失效，请重新投票',action_invalidated:'原行动已失效，可继续其他操作',failed:'提交失败',unknown:'结果未确认'};
</script>
{#if session.actionStatus}
    {const status = $derived(session.actionStatus)}
    <div class="turn-receipt" role="status" data-submit-state={status.state}>{label ?? actions[status.key.split('/')[0]] ?? '操作'} · {statuses[status.state]}
        {status.code && status.code !== 'unconfirmed' ? ' '+reason(status.code) : ''}
        {#if status.state === 'unknown' && session.queue?.hasPending}
            <button onclick={()=>session.queue?.verify()}>重新核对</button>
            <button onclick={()=>{if (confirm('结果仍未确认。结束核对并恢复其他操作？')) session.queue?.dismiss();}}>结束核对</button>
        {/if}
    </div>
{/if}
