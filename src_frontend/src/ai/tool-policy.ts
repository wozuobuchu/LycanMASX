type ToolPolicy = {
    task: string;
    priority: number;
    /** Calls in one reply share a charge. A null group has no per-window batch limit. */
    batchGroup: string | null;
    stopOnFailure: boolean;
    executor: 'game' | 'recall' | 'wait' | 'note';
    allowAfterWindow: boolean;
};

// Resolve these rules locally for both fresh replies and saved checkpoints.
// A model argument or a serialized call must never grant itself a longer lifetime.
const chatTask = 'text 会原样送给频道里的玩家。建议用自己的话先说判断或提议，再从本局选一条关键依据，讲清它为什么支持你的看法。线索不足时，可以直接追问影响判断的疑点。省去寒暄和逐席复盘。';
const policies = {
    recall:             {priority:0, executor:'recall', stopOnFailure:false, allowAfterWindow:false, batchGroup:'recall',
        task:'多项查询请在同一回复中分别调用 recall。query 可填 3号、窗口2、关键词、public#12、private#12 或「警选」。有更早记录时可填「更早」。窗口可查熊咆哮与狼队刀票。警选记录仅说明本席看到的候选名单变化。'},
    append_note:        {priority:0, executor:'note',   stopOnFailure:false, allowAfterWindow:true, batchGroup:'notes',
        task:'追加一条仅自己可见的笔记。已有 16 条时，先删除再追加。'},
    update_note:        {priority:0, executor:'note',   stopOnFailure:false, allowAfterWindow:true, batchGroup:'notes',
        task:'用新正文替换指定笔记，成功后返回新编号，原编号失效。'},
    delete_note:        {priority:0, executor:'note',   stopOnFailure:false, allowAfterWindow:true, batchGroup:'notes',
        task:'删除本人指定编号的笔记，释放一个空位。'},
    speak:              {priority:1, executor:'game',   stopOnFailure:true,  allowAfterWindow:false, batchGroup:'speak',
        task:chatTask},
    faction_chat:       {priority:1, executor:'game',   stopOnFailure:false, allowAfterWindow:false, batchGroup:'faction_chat',
        task:chatTask},
    collaboration_chat: {priority:1, executor:'game',   stopOnFailure:false, allowAfterWindow:false, batchGroup:'collaboration_chat',
        task:chatTask},
    use_skill:          {priority:2, executor:'game',   stopOnFailure:true,  allowAfterWindow:false, batchGroup:'use_skill',
        task:'按实例的候选、数量和协助者选座'},
    vote:               {priority:2, executor:'game',   stopOnFailure:true,  allowAfterWindow:false, batchGroup:'vote',
        task:'target 从 candidates 选一席，允许 null 时可用 null 弃权'},
    sheriff_candidacy:  {priority:2, executor:'game',   stopOnFailure:true,  allowAfterWindow:false, batchGroup:'sheriff_candidacy',
        task:'报名时只表态一次，standing 填 true 上警或 false 不上警。警上发言及警选 PK 期间可填 false 退水，退水后仍无警选票。'},
    reply:              {priority:2, executor:'game',   stopOnFailure:false, allowAfterWindow:false, batchGroup:'reply',
        task:'用 choice 答复本项邀请或裁定，按需选 targets'},
    pass:               {priority:3, executor:'game',   stopOnFailure:true,  allowAfterWindow:false, batchGroup:null,
        task:'放弃本窗剩余技能'},
    wait:               {priority:4, executor:'wait',   stopOnFailure:true,  allowAfterWindow:false, batchGroup:null,
        task:'等待新消息或新的行动机会。倒计时不会唤醒你，可能一直等到超时。临近截止时优先完成待办。'},
    end_speak:          {priority:5, executor:'game',   stopOnFailure:true,  allowAfterWindow:false, batchGroup:null,
        task:'直接交棒。'},
} as const satisfies Record<string,ToolPolicy>;

function toolFamily(tool:string) {
    if (tool.startsWith('use_skill_')) return 'use_skill';
    if (tool.startsWith('reply_')) return 'reply';
    if (tool.startsWith('collaboration_chat_')) return 'collaboration_chat';
    return tool;
}

// Unknown calls keep their position among game actions for normal validation and feedback.
const unknown:ToolPolicy = {task:'',priority:2,batchGroup:null,executor:'game',stopOnFailure:true,allowAfterWindow:false};

export function toolPolicy(tool:string):Readonly<ToolPolicy> {
    const family = toolFamily(tool);
    return Object.hasOwn(policies,family) ? policies[family as keyof typeof policies] : unknown;
}

export function isNote(tool:string) {
    return toolPolicy(tool).executor === 'note';
}
