import { defaultText } from '../../i18n/index.ts';
import { skillIndex } from '../../data/catalog.ts';
import { actionKey } from '../../protocol/actions/rules.ts';
import type { Action, Board, Fields, Pair } from '../../protocol/messages.ts';
import { toolName } from '../action-adapter.ts';
import { toolPolicy } from '../tool-policy.ts';
import { anonymousGift } from '../context/visibility.ts';
import { speechProgress } from './speech.ts';

export function wolfTactics({deck, rules}: Board['configuration'], t = defaultText) {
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

export function promptOptions(pair:Pair, actions:Action[], publicEvents:Fields[], gap:boolean, packActed:boolean, t = defaultText) {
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
        const key = toolPolicy(tool).task;
        let task = key ? t(key) : '';
        if (mayWithdraw && a.action === 'sheriff_candidacy')
            task = t('withdrawRule');
        if (mayWithdraw && a.action === 'end_speech')
            task = t('stayCandidate');
        if ((a.action === 'game_chat' && a.channel === 'game') && board.speech?.current === hand.seat) {
            task += speechProgress(board,board.speech,publicEvents,gap,t);
        }
        if (isWolf && a.channel === 'faction')
            task += t('packAdvice');
        if (isWolf && a.channel === 'game')
            task += t('publicAdvice');
        if (isWolf && a.action === 'use_skill') {
            if (a.skill === 'wolf_attack') task += packActed
                ? t('packActed')
                : t('packVote');
            if (a.skill === 'self_destruct')
                task = t('saveExplosion');
            if (a.skill === 'self_destruct_attack')
                task = t('explosiveKill');
        }
        const visible = anonymousGift(a);
        const choices = a.selected_skills ? {selected_skills:[...a.selected_skills].sort(skillIndex.compare)} : {};
        return {tool,...visible,...choices,task,key:actionKey(a)};
    });
}
