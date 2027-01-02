import type { Translate } from '../../i18n/index.ts';
import type { PromptTranslate } from '../../i18n/prompts.ts';
import { skillIndex } from '../../data/catalog.ts';
import { dreamReport, skillDecision } from '../../data/skill-decisions.ts';
import { isSpeechSkill } from '../../protocol/actions.ts';
import { object, type Action, type Board, type Fields, type Pair } from '../../protocol/messages.ts';
import { toolName } from '../action-adapter.ts';
import { toolPolicy } from '../tool-policy.ts';
import { anonymousGift } from '../context/visibility.ts';
import { ballotProgress, type SpeechPrompt } from './speech.ts';

export function wolfTactics({deck, rules}: Board['configuration'], t:PromptTranslate) {
    const claims = [];
    if (deck.seer > 0) claims.push(t('claimSeer'));
    if (deck.awakened_seer > 0) claims.push(t('claimPair'));
    const publicAlly = claims.length ? t('allySeer') : t('allyVillage');
    const tactics = [
        t('wolfPush'),
        t('wolfHide'),
        t('wolfCover', {ally:publicAlly}),
    ];
    if (claims.length) {
        let claim = t('wolfClaim', {claims:claims.join(t('alternative'))});
        if (rules.sheriff) claim += t('wolfSheriff');
        tactics.push(claim);
    }
    return tactics;
}

export type OfferedAction = Action & {tool:string; task:string};

/** Replay and the model share the same user message. Local utilities need only their tool definitions. */
export function modelInput(view:{options:OfferedAction[]}) {
    const options = view.options.filter(a => {
        const executor = toolPolicy(a.tool ?? toolName(a)).executor;
        return executor === 'game' || executor === 'wait';
    }).map(({task,direction,...option}) => option);
    return JSON.stringify({...view,options});
}

/** Copies can change the base skill even outside its activation window. */
export function instanceRule(instance:Fields, t:Translate) {
    if (typeof instance.enhanced !== 'boolean') return '';
    if (instance.skill === 'awakened_attack') return t(instance.enhanced ? 'piercingAttack' : 'normalAttack');
    if (instance.enhanced && instance.skill === 'protect') return t('enhancedGuard');
    if (instance.enhanced && instance.skill === 'pure_white_inspection') return t('nonlethalInspection');
    return '';
}

export function promptOptions(pair:Pair, actions:Action[], publicEvents:Fields[], gap:boolean, attack:Action|undefined, speech:SpeechPrompt, t:PromptTranslate): OfferedAction[] {
    const board = pair.room.current_game!;
    const hand = pair.self.current_game!;
    const isWolf = hand.faction === 2;
    const {mayWithdraw} = speech;
    // Keep the relative positions of unrelated action types and the IDs of equal skill instances.
    const skills = actions.filter(a => a.action === 'use_skill').sort((a,b) => skillIndex.compare(a.skill ?? '',b.skill ?? ''));
    let nextSkill = 0;
    return actions.map(option => {
        const a = option.action === 'use_skill' ? skills[nextSkill++] : option;
        const tool = toolName(a);
        const key = toolPolicy(tool).task;
        let task = key === 'directionTask' ? t(key,{direction:a.direction ?? 'clockwise'}) : key ? t(key) : '';
        if (a.action === 'use_skill' && a.skill_instance_id && Array.isArray(hand.skills)) {
            const instance = hand.skills.find(row => object(row) && row.skill_instance_id === a.skill_instance_id);
            if (object(instance)) task = instanceRule(instance,t) + task;
        }
        if (a.action === 'vote') {
            if (!a.candidates?.includes(null)) task = t('voteRequired');
            task += ballotProgress(board,publicEvents,gap,t);
        }
        if (a.action === 'decision') {
            if (board.phase === 'badge_transfer') task = t('badgeDecision');
            if (board.phase === 'collaboration') task = t('approvePoison');
            const decision = skillDecision(board.phase);
            if (a.choices?.length === 1 && a.choices[0] === 'reject') {
                task = t(decision?.reject ?? 'reject');
            } else if (decision) {
                task = t(decision.hint);
                const report = dreamReport(pair);
                if (report) task = t(report.acted ? 'dreamActed' : 'dreamIdle',
                    {when:'',target:t('seatNumber',{seat:report.target})}) + ' ' + task;
            }
        }
        if (a.skill === 'awakened_protect' && isSpeechSkill(a,board.phase)) task = t('dayGuardTask');
        if (mayWithdraw && a.action === 'sheriff_candidacy')
            task = t('withdrawRule');
        if (mayWithdraw && a.action === 'end_speech')
            task = t('stayCandidate');
        if (a.action === 'game_chat' && a.channel === 'game' && speech.detail)
            task = speech.detail;
        if (isWolf && a.channel === 'faction')
            task = attack ? t('packChat') : task + t('packAdvice');
        if (isWolf && a.channel === 'game')
            task += speech.publicAdvice;
        if (isWolf && a.action === 'use_skill') {
            if (a === attack) task = t('packVote');
            if (a.skill === 'self_destruct')
                task = speech.explosion;
            if (a.skill === 'self_destruct_attack')
                task = t('explosiveKill');
        }
        const visible = anonymousGift(a);
        const choices = a.selected_skills ? {selected_skills:[...a.selected_skills].sort(skillIndex.compare)} : {};
        return {tool,action:a.action,...visible,...choices,task};
    });
}
