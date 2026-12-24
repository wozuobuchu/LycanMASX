import { GameError } from '../protocol/messages.ts';
import type { ManagementState } from '../session/room-management.svelte';

export const managementText:Partial<Record<ManagementState,string>> = {
    checking:'核对房间操作结果',
    accepted:'已核对，房间操作已生效',
    unconfirmed:'房间操作结果未确认，请查看当前房间后重新选择',
};

const errors: Record<string, string> = {
    local_admin_required:'请从本机前端直连或通过 SSH 本地转发注册管理员', invalid_host:'请输入有效的 IP 地址或域名', invalid_port:'端口须为 1–65535 的整数', invalid_name:'昵称须为 1–16 个 UTF-8 字节',
    disconnected:'连接已断开，请检查服务器地址', timeout:'等待回执超时', busy:'服务器繁忙，请稍后重试',
    replaced:'此身份已在另一连接打开', invalid_credentials:'临时身份已失效，请重新注册', session_expired:'身份已过期，请重新注册',
    room_unavailable:'房间已关闭或目录已更新，请重新选房', member_kicked:'已被移出房间，可以重新选房',room_closed:'房间已关闭，可以重新选房', room_full:'房间已满，请重新选房',
    invalid_seat:'该座位不可用，请重新选择', seat_occupied:'该席已有人，请重新选择', invalid_template:'房规或配牌无效',
    room_running:'对局正在进行，此操作仅在闲置大厅可用', role_not_in_deck:'当前牌组中没有所锁的身份',
    stale_configuration:'配牌已刷新，请重新选择身份', spectator_forbidden:'此操作需要本人入座',
    unsupported_rule:'此房规不受支持', forbidden:'当前没有此权限', invalid_permission:'当前没有此权限',
    wrong_phase:'阶段已变，请按最新牌面重新选择', invalid_target:'当前目标不可用', deadline_passed:'行动时间已结束',
    stale_window:'行动窗口已变', wrong_game:'对局已变', duplicate_action:'操作已提交，正在核对', invalid_command:'操作参数无效',
    message_too_large:'消息超出服务器限额', not_ready:'开局条件尚未满足', not_member:'当前不在房间内',
    already_in_room:'当前已在房内', cancelled:'操作已取消', logged_out:'身份已注销', invalid_reply:'服务端返回的数据无效',
    unconfirmed:'结果未确认', verification_closed:'已结束核对，请查看当前牌桌后再操作', decision_closed:'此项决策已关闭，可继续其他操作',
    retry_exhausted:'已达到重试上限，请重新选择',invalid_chat:'发言须包含有效内容，且不超过 500 个码点和 2048 字节',
};
export function reason(error: unknown) {
    if (error instanceof Error && !(error instanceof GameError)) return error.message;
    const code = error instanceof GameError ? error.code : String(error);
    if (error instanceof GameError && code === 'reconnecting') return '连接中断，正在尝试恢复（'+error.detail.attempt+'/7）';
    if (error instanceof GameError && code === 'invalid_template' && error.detail.reason === 'requires_good_and_wolves')
        return '配牌中至少需要一名好人和一名狼人，请调整角色张数';
    const details = error instanceof GameError ? [error.detail.field, error.detail.reason].filter(Boolean).join(' ') : '';
    return (errors[code] ?? ('操作未完成（' + code + '）')) + (details ? ' ' + details : '');
}
