import { translator, Language } from '../i18n/index.ts';
import type { Pair, Action, Fields } from '../protocol/messages.ts';
import { catalogFor, randomTargetSkills, type SkillId } from '../data/catalog.ts';
import { moveArgs } from './action-adapter.ts';
import type { SpeechDirection } from './speech-direction.ts';

/** Choose one remaining server action when this seat must finish without another inference. */
export function automaticMove(pair: Pair, menu: Action[], language:Language = Language.Simplified, direction:SpeechDirection = 'clockwise') {
    const t = translator(language);
    const {skills} = catalogFor(language);
    const phase = pair.room.current_game!.phase;
    for (const action of menu) {
        let input: Fields;
        let label: string;
        switch (action.action) {
            case 'end_speech': input = {}; label = t('endSpeech'); break;
            case 'pass': input = {}; label = t('passRemainingSkills'); break;
            case 'vote': input = {target:null}; label = t('abstain'); break;
            case 'sheriff_candidacy':
                if (phase !== 'sheriff_signup') continue;
                input = {standing:false}; label = t('declineCandidacy'); break;
            case 'decision':
                input = {choice:phase === 'speech_order' ? direction : 'reject',targets:[]};
                label = phase === 'speech_order' ? t(direction) : t('rejectDecision', {id:action.decision_id}); break;
            case 'use_skill': {
                if (phase !== 'night_actions' || !action.skill || !randomTargetSkills.has(action.skill)) continue;
                const candidates = action.candidates?.filter(seat => seat !== null);
                if (!candidates?.length) continue;
                const target = candidates[Math.floor(Math.random()*candidates.length)];
                input = {targets:[target]}; label = t('automaticTarget', {skill:skills[action.skill as SkillId].name, seat:target}); break;
            }
            default: continue;
        }
        const args = moveArgs(pair,action,input);
        if (args) return {action,args,label};
    }
}
