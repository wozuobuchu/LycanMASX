export const badgeExplosion = {
    name: '自爆吞警徽',
    modes: {
        single: '固定单爆',
        double: '固定双爆',
    },
    single: '第一次有效普通自爆即吞警徽。',
    double: '第一次有效普通自爆将警选推迟到次日，累计第二次吞警徽。',
    carry: '有效自爆带人立即吞警徽。',
};
export type BadgeExplosionMode = keyof typeof badgeExplosion.modes;

export function electionExplosionRule(mode: string | boolean | undefined) {
    if (mode !== 'single' && mode !== 'double') return `本局快照未提供有效的自爆吞警徽门槛。警上和警选 PK 发言期间，${badgeExplosion.carry}`;
    return `本局自爆吞警徽选用「${badgeExplosion.modes[mode]}」。警上和警选 PK 发言期间，${badgeExplosion[mode]}${badgeExplosion.carry}`;
}
