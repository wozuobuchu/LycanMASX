import { dictionaries } from '../i18n/index.ts';
import { uiLanguage } from '../i18n/ui.ts';

// Array positions are registration IDs stored in profiles and recordings. Append new public art at the end.
const publicPortraits = ["owl","hare","fox","deer","finch","bear","red-panda","snow-leopard","penguin","orca","luna-moth","jellyfish","ginkgo","lighthouse","ringed-planet","camellia","balloon","record","raccoon","otter","kingfisher","koi","sea-turtle","firefly","lily-of-the-valley","alpine-peak","sailboat","camera","hourglass","compass"] as const;
export const publicAvatars = publicPortraits.map((key,id) => ({ id, key, get name() { return dictionaries[uiLanguage()].avatarNames[id]; } }));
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
export type Avatar = (typeof publicPortraits)[number];
export type AvatarSymbol = Avatar | (typeof modelAvatars)[number]['key'];

export function playerAvatarSymbol(userId: string, avatar?: unknown): AvatarSymbol {
    if (typeof avatar === 'number' && Number.isInteger(avatar) && avatar >= 0 && avatar <= 255) {
        return avatarsById.get(avatar)?.key ?? 'owl';
    }
    // Hash the decimal UID directly to avoid numeric precision loss.
    let hash = 0;
    for (const char of userId) hash = (Math.imul(hash, 31) + char.charCodeAt(0)) >>> 0;
    return publicPortraits[hash % publicPortraits.length];
}
