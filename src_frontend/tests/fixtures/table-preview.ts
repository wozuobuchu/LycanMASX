import type { Avatar, Scene } from '../../src/data/game-art';
import type { GameTemplate } from '../../src/data/catalog.ts';

// Two stills from the same seat's view. Unrevealed opponent roles are absent.
export const players = [
    { name: '望舒', avatar: 'owl' },
    { name: '白榆', avatar: 'hare' },
    { name: '青栎', avatar: 'fox' },
    { name: '鹿鸣', avatar: 'deer' },
    { name: '云雀', avatar: 'finch' },
    { name: '南山', avatar: 'bear' },
    { name: '知秋', avatar: 'deer' },
    { name: '闻溪', avatar: 'owl' },
    { name: '栗子', avatar: 'bear' },
    { name: '远岫', avatar: 'fox' },
    { name: '冬青', avatar: 'hare' },
    { name: '栖迟', avatar: 'finch' },
    { name: '松墨', avatar: 'bear' },
    { name: '星野', avatar: 'fox' },
    { name: '清禾', avatar: 'deer' },
    { name: '月白', avatar: 'owl' },
] as const satisfies readonly { name: string; avatar: Avatar }[];

export const mySeat = 0;
export const myRole = 'seer';
type Message = { time: string; seat?: number; text: string };
type Preview = {
    round: number; phase: string; countdown: string; speaker?: number;
    eliminated?: { seat: number; role?: 'villager' }; inspection?: { seat: number; faction: string };
    messages: Message[];
};

export function tablePreview(template: GameTemplate, scene: Scene): Preview {
    if (scene === 'night') return {
        round: 1, phase: '夜间行动', countdown: '00:28',
        messages: [
            { time: '21:00', text: `${template.players} 位玩家已入座，底牌已分发。` },
            { time: '21:01', text: '进入第一夜，公开发言暂停。' },
        ],
    };
    const reveal = template.rules.revealEliminatedRoles;
    return {
        round: 1, phase: '白昼发言', countdown: '00:42', speaker: 2,
        eliminated: { seat: 5, role: reveal ? 'villager' : undefined }, inspection: { seat: 1, faction: '好人' },
        messages: [
            { time: '08:00', text: reveal ? '天亮了。5 号南山出局，亮牌为平民。' : '天亮了。5 号南山出局。' },
            { time: '08:01', seat: 0, text: '我先听听大家的想法。' },
            { time: '08:02', seat: 1, text: '我会留意今天的发言顺序。' },
            { time: '08:03', seat: 2, text: '轮到我了。白榆，你刚才提到顺序，能说说原因吗？' },
        ],
    };
}
