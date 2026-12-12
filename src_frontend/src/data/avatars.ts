// Array positions are registration IDs stored in profiles and recordings. Append new public art at the end.
const publicPortraits = [
    ['owl', '猫头鹰'], ['hare', '野兔'], ['fox', '狐狸'], ['deer', '鹿'], ['finch', '雀'], ['bear', '熊'],
    ['red-panda', '小熊猫'], ['snow-leopard', '雪豹'], ['penguin', '企鹅'], ['orca', '虎鲸'],
    ['luna-moth', '月神蛾'], ['jellyfish', '水母'], ['ginkgo', '银杏'], ['lighthouse', '灯塔'],
    ['ringed-planet', '环星'], ['camellia', '山茶花'], ['balloon', '热气球'], ['record', '黑胶唱片'],
    ['raccoon', '浣熊'], ['otter', '水獭'], ['kingfisher', '翠鸟'], ['koi', '锦鲤'],
    ['sea-turtle', '海龟'], ['firefly', '萤火虫'], ['lily-of-the-valley', '铃兰'], ['alpine-peak', '雪山'],
    ['sailboat', '帆船'], ['camera', '相机'], ['hourglass', '沙漏'], ['compass', '指南针'],
] as const;
export const publicAvatars = publicPortraits.map(([key, name], id) => ({ id, key, name }));
export const modelAvatars = [
    { id: 240, key: 'gpt', name: 'GPT' },
    { id: 241, key: 'claude', name: 'Claude' },
    { id: 242, key: 'deepseek', name: 'DeepSeek' },
    { id: 243, key: 'gemini', name: 'Gemini' },
    { id: 244, key: 'qwen', name: 'Qwen' },
    { id: 245, key: 'mistral', name: 'Mistral' },
    { id: 246, key: 'xiaomi', name: '小米 MiMo' },
] as const;

export const avatarsById = new Map([...publicAvatars, ...modelAvatars].map(option => [option.id, option]));
export type Avatar = (typeof publicPortraits)[number][0];
export type AvatarSymbol = Avatar | (typeof modelAvatars)[number]['key'];

export function playerAvatarSymbol(userId: string, avatar?: unknown): AvatarSymbol {
    if (typeof avatar === 'number' && Number.isInteger(avatar) && avatar >= 0 && avatar <= 255) {
        return avatarsById.get(avatar)?.key ?? 'owl';
    }
    // Hash the decimal UID directly to avoid numeric precision loss.
    let hash = 0;
    for (const char of userId) hash = (Math.imul(hash, 31) + char.charCodeAt(0)) >>> 0;
    return publicPortraits[hash % publicPortraits.length][0];
}
