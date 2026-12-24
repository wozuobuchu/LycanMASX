import { skillIndex } from '../../data/catalog.ts';
import { actionKey } from '../../protocol/actions/rules.ts';
import type { Action, Board, Fields, Pair } from '../../protocol/messages.ts';
import { toolName } from '../action-adapter.ts';
import { toolPolicy } from '../tool-policy.ts';
import { anonymousGift } from '../context/visibility.ts';
import { speechProgress } from './speech.ts';

export function wolfTactics({deck, rules}: Board['configuration']) {
    const claims = [];
    if (deck.seer > 0) claims.push('冒充普通预言家，编报对一席的查验，说明给谁发金水或查杀');
    if (deck.awakened_seer > 0) claims.push('冒充觉醒预言家，编报同验的两席及这组是否含狼');
    const publicAlly = claims.length ? '你判断的真预言家或其他好人' : '你判断的好人';
    const tactics = [
        '冲锋时，在公开发言中为狼队友站边，投票配合他的主张，用桌上的发言或票型解释理由。',
        '潜水时，少带节奏，轮到自己发言就简短交代判断和投票倾向。',
        `倒钩时，公开支持${publicAlly}。必要时质疑狼队友或投他出局，争取好人信任。`,
    ];
    if (claims.length) {
        let claim = '悍跳时可以' + claims.join('，也可以') + '。后续发言要和先前报过的查验一致。';
        if (rules.sheriff) claim += '上警争警徽时可以报警徽流，说清下一夜准备验谁，以及不同查验结果下分别把警徽交给谁。';
        tactics.push(claim);
    }
    return tactics;
}

export function promptOptions(pair:Pair, actions:Action[], publicEvents:Fields[], gap:boolean, packActed:boolean) {
    const board = pair.room.current_game!;
    const hand = pair.self.current_game!;
    const isWolf = hand.faction === 2;
    const mayWithdraw = (board.phase === 'sheriff_speech' || (board.phase === 'tie_speech' && board.vote?.kind === 'sheriff')) &&
        actions.some(a => a.action === 'sheriff_candidacy' && a.standing?.includes(false));
    // Keep the relative positions of unrelated action types and the IDs of equal skill instances.
    const skills = actions.filter(a => a.action === 'use_skill').sort((a,b) => skillIndex.compare(a.skill ?? '',b.skill ?? ''));
    let nextSkill = 0;
    return actions.map(option => {
        const a = option.action === 'use_skill' ? skills[nextSkill++] : option;
        const tool = toolName(a);
        let task = toolPolicy(tool).task;
        if (mayWithdraw && a.action === 'sheriff_candidacy')
            task = 'standing 只能填 false，提交后正式退水。本次警选中，曾上警的候选人始终没有选票。公开表示支持谁只是一条发言。';
        if (mayWithdraw && a.action === 'end_speech')
            task = '结束本轮发言并保留候选资格。若决定退水，请选择 sheriff_candidacy。';
        if ((a.action === 'game_chat' && a.channel === 'game') && board.speech?.current === hand.seat) {
            task += speechProgress(board,board.speech,publicEvents,gap);
        }
        if (isWolf && a.channel === 'faction')
            task += '和互认队友夜聊时可以只谈刀口，也可以商量白天谁负责哪种战术。收到提议后可以认领分工或提出调整。';
        if (isWolf && a.channel === 'game')
            task += '全桌都听得到。考虑伪装和争取信任。若夜里已有分工，就按你对外声称的身份发言。' +
                '即使你已自爆、翻牌或出局，遗言仍要帮狼队取胜。可以承认自己已公开的身份，队友身份、未公开的刀口、夜聊和分工仍须保密。' +
                '可以用公开发言和票型为某席辩护、质疑或反踩，也可以诈唬。可以引用或质疑别人公开说过的话，别用狼队私下的信息替它作证。';
        if (isWolf && a.action === 'use_skill') {
            if (a.skill === 'wolf_attack') task += packActed
                ? '。本次狼刀窗口已有队友在狼聊发言、投刀或明确弃刀。结合队友意见和票型，从合法候选中选择目标，在本次回复中投刀，不要调用 wait。可以同时发狼聊。'
                : '。结合队友实际发言和已投目标选择刀口。';
            if (a.skill === 'self_destruct')
                task = '默认保留普通自爆。首日还没人公开发言、也没有具体威胁时，旁听就选 wait，轮到自己就正常发言并交棒。' +
                    '刚写的笔记、自己的猜想和工具再次出现都不算新证据。若刚决定保留自爆且没有新证据，维持原决定。' +
                    '只有发言、票型等具体证据能说明现在打断能为狼队换来什么，才考虑自爆。例如你的身份已暴露，立即打断能阻止后位好人归票放逐狼队友。' +
                    '刚上警、有人跳预言家、受到一般质疑或房规允许单爆吞徽，单凭这些都应继续正常行动。';
            if (a.skill === 'self_destruct_attack')
                task = '若发言、票型或本席掌握的信息指向值得带走的关键目标，可以在身份仍隐藏时主动自爆带人。在两种自爆中选择本项，用 targets 指定该席。';
        }
        const visible = anonymousGift(a);
        const choices = a.selected_skills ? {selected_skills:[...a.selected_skills].sort(skillIndex.compare)} : {};
        return {tool,...visible,...choices,task,key:actionKey(a)};
    });
}
