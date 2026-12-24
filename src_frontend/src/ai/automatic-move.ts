import type { Pair, Action, Fields } from '../protocol/messages.ts';
import { skills, randomTargetSkills, type SkillId } from '../data/catalog.ts';
import { moveArgs } from './action-adapter.ts';

/** Choose one remaining server action when this seat must finish without another inference. */
export function automaticMove(pair: Pair, menu: Action[]) {
    const phase = pair.room.current_game!.phase;
    for (const action of menu) {
        let input: Fields;
        let label: string;
        switch (action.action) {
            case 'end_speech': input = {}; label = '直接交棒'; break;
            case 'pass': input = {}; label = '放弃剩余技能'; break;
            case 'vote': input = {target:null}; label = '弃权'; break;
            case 'sheriff_candidacy':
                if (phase !== 'sheriff_signup') continue;
                input = {standing:false}; label = '不竞选'; break;
            case 'decision':
                input = {choice:phase === 'speech_order' ? 'clockwise' : 'reject',targets:[]};
                label = phase === 'speech_order' ? '选择顺时针' : '拒绝决策 '+action.decision_id; break;
            case 'use_skill': {
                if (phase !== 'night_actions' || !action.skill || !randomTargetSkills.has(action.skill)) continue;
                const candidates = action.candidates?.filter(seat => seat !== null);
                if (!candidates?.length) continue;
                const target = candidates[Math.floor(Math.random()*candidates.length)];
                input = {targets:[target]}; label = skills[action.skill as SkillId].name+'选择 '+target+' 号'; break;
            }
            default: continue;
        }
        const args = moveArgs(pair,action,input);
        if (args) return {action,args,label};
    }
}
