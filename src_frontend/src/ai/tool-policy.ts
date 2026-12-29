import type { Message } from '../i18n/index.ts';

type Instruction = Exclude<Extract<Message, `${string}Task`>,'turnTask'>;
type ToolPolicy = {
    task: '' | Instruction;
    priority: number;
    stopOnFailure: boolean;
    executor: 'game' | 'recall' | 'wait' | 'note' | 'direction';
    allowAfterWindow: boolean;
};

// Resolve these rules locally for both fresh replies and saved checkpoints.
// A model argument or a serialized call must never grant itself a longer lifetime.
const policies = {
    set_speech_direction: {priority:0, executor:'direction',  stopOnFailure:false, allowAfterWindow:false, task:'directionTask'},
    recall:               {priority:0, executor:'recall',     stopOnFailure:false, allowAfterWindow:false, task:'recallTask'},
    append_note:          {priority:0, executor:'note',       stopOnFailure:false, allowAfterWindow:true,  task:'appendTask'},
    update_note:          {priority:0, executor:'note',       stopOnFailure:false, allowAfterWindow:true,  task:'updateTask'},
    delete_note:          {priority:0, executor:'note',       stopOnFailure:false, allowAfterWindow:true,  task:'deleteTask'},
    speak:                {priority:1, executor:'game',       stopOnFailure:true,  allowAfterWindow:false, task:'chatTask'},
    faction_chat:         {priority:1, executor:'game',       stopOnFailure:false, allowAfterWindow:false, task:'chatTask'},
    collaboration_chat:   {priority:1, executor:'game',       stopOnFailure:false, allowAfterWindow:false, task:'chatTask'},
    use_skill:            {priority:2, executor:'game',       stopOnFailure:true,  allowAfterWindow:false, task:'skillTask'},
    vote:                 {priority:2, executor:'game',       stopOnFailure:true,  allowAfterWindow:false, task:'voteTask'},
    sheriff_candidacy:    {priority:2, executor:'game',       stopOnFailure:true,  allowAfterWindow:false, task:'signupTask'},
    reply:                {priority:2, executor:'game',       stopOnFailure:false, allowAfterWindow:false, task:'replyTask'},
    pass:                 {priority:3, executor:'game',       stopOnFailure:true,  allowAfterWindow:false, task:'passTask'},
    wait:                 {priority:4, executor:'wait',       stopOnFailure:true,  allowAfterWindow:false, task:'waitTask'},
    end_speak:            {priority:5, executor:'game',       stopOnFailure:true,  allowAfterWindow:false, task:'endTask'},
} as const satisfies Record<string,ToolPolicy>;

function toolFamily(tool:string) {
    if (tool.startsWith('use_skill_')) return 'use_skill';
    if (tool.startsWith('reply_')) return 'reply';
    if (tool.startsWith('collaboration_chat_')) return 'collaboration_chat';
    return tool;
}

// Unknown calls keep their position among game actions for normal validation and feedback.
const unknown:ToolPolicy = {task:'',priority:2,executor:'game',stopOnFailure:true,allowAfterWindow:false};

export function toolPolicy(tool:string):Readonly<ToolPolicy> {
    const family = toolFamily(tool);
    return Object.hasOwn(policies,family) ? policies[family as keyof typeof policies] : unknown;
}

export function isNote(tool:string) {
    return toolPolicy(tool).executor === 'note';
}
