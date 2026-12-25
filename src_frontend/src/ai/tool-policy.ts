import type { Message } from '../i18n/index.ts';

type Instruction = Exclude<Extract<Message, `${string}Task`>,'turnTask'>;
type ToolPolicy = {
    task: '' | Instruction;
    priority: number;
    /** Calls in one reply share a charge. A null group has no per-window batch limit. */
    batchGroup: string | null;
    stopOnFailure: boolean;
    executor: 'game' | 'recall' | 'wait' | 'note';
    allowAfterWindow: boolean;
};

// Resolve these rules locally for both fresh replies and saved checkpoints.
// A model argument or a serialized call must never grant itself a longer lifetime.
const chatTask = 'chatTask';
const policies = {
    recall:             {priority:0, executor:'recall', stopOnFailure:false, allowAfterWindow:false, batchGroup:'recall',
        task:'recallTask'},
    append_note:        {priority:0, executor:'note',   stopOnFailure:false, allowAfterWindow:true, batchGroup:'notes',
        task:'appendTask'},
    update_note:        {priority:0, executor:'note',   stopOnFailure:false, allowAfterWindow:true, batchGroup:'notes',
        task:'updateTask'},
    delete_note:        {priority:0, executor:'note',   stopOnFailure:false, allowAfterWindow:true, batchGroup:'notes',
        task:'deleteTask'},
    speak:              {priority:1, executor:'game',   stopOnFailure:true,  allowAfterWindow:false, batchGroup:'speak',
        task:chatTask},
    faction_chat:       {priority:1, executor:'game',   stopOnFailure:false, allowAfterWindow:false, batchGroup:'faction_chat',
        task:chatTask},
    collaboration_chat: {priority:1, executor:'game',   stopOnFailure:false, allowAfterWindow:false, batchGroup:'collaboration_chat',
        task:chatTask},
    use_skill:          {priority:2, executor:'game',   stopOnFailure:true,  allowAfterWindow:false, batchGroup:'use_skill',
        task:'skillTask'},
    vote:               {priority:2, executor:'game',   stopOnFailure:true,  allowAfterWindow:false, batchGroup:'vote',
        task:'voteTask'},
    sheriff_candidacy:  {priority:2, executor:'game',   stopOnFailure:true,  allowAfterWindow:false, batchGroup:'sheriff_candidacy',
        task:'signupTask'},
    reply:              {priority:2, executor:'game',   stopOnFailure:false, allowAfterWindow:false, batchGroup:'reply',
        task:'replyTask'},
    pass:               {priority:3, executor:'game',   stopOnFailure:true,  allowAfterWindow:false, batchGroup:null,
        task:'passTask'},
    wait:               {priority:4, executor:'wait',   stopOnFailure:true,  allowAfterWindow:false, batchGroup:null,
        task:'waitTask'},
    end_speak:          {priority:5, executor:'game',   stopOnFailure:true,  allowAfterWindow:false, batchGroup:null,
        task:'endTask'},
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
