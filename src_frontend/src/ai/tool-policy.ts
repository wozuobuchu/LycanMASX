type ToolPolicy = {
    priority: number;
    executor: 'game' | 'recall' | 'wait' | 'note';
    allowAfterWindow: boolean;
};

// Resolve these rules locally for both fresh replies and saved checkpoints.
// A model argument or a serialized call must never grant itself a longer lifetime.
const policies = {
    recall:             {priority:0, executor:'recall', allowAfterWindow:false},
    speak:              {priority:1, executor:'game',   allowAfterWindow:false},
    faction_chat:       {priority:1, executor:'game',   allowAfterWindow:false},
    collaboration_chat: {priority:1, executor:'game',   allowAfterWindow:false},
    use_skill:          {priority:2, executor:'game',   allowAfterWindow:false},
    vote:               {priority:2, executor:'game',   allowAfterWindow:false},
    sheriff_candidacy:  {priority:2, executor:'game',   allowAfterWindow:false},
    reply:              {priority:2, executor:'game',   allowAfterWindow:false},
    pass:               {priority:3, executor:'game',   allowAfterWindow:false},
    wait:               {priority:4, executor:'wait',   allowAfterWindow:false},
    end_speak:          {priority:5, executor:'game',   allowAfterWindow:false},
    append_note:        {priority:6, executor:'note',   allowAfterWindow:true},
    update_note:        {priority:6, executor:'note',   allowAfterWindow:true},
    delete_note:        {priority:6, executor:'note',   allowAfterWindow:true},
} as const satisfies Record<string,ToolPolicy>;

export function toolFamily(tool:string) {
    if (tool.startsWith('use_skill_')) return 'use_skill';
    if (tool.startsWith('reply_')) return 'reply';
    if (tool.startsWith('collaboration_chat_')) return 'collaboration_chat';
    return tool;
}

// Unknown calls keep their position among game actions for normal validation and feedback.
const unknown:ToolPolicy = {priority:2,executor:'game',allowAfterWindow:false};

export function toolPolicy(tool:string):Readonly<ToolPolicy> {
    const family = toolFamily(tool);
    return Object.hasOwn(policies,family) ? policies[family as keyof typeof policies] : unknown;
}

export function isNote(tool:string) {
    return toolPolicy(tool).executor === 'note';
}
