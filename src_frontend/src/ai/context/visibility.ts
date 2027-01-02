import { identifiesMerchantDonor, object, type Board, type Fields } from '../../protocol/messages.ts';

export const handFields = ['seat','role','dealt_role','observed_role','faction','known_wolves','mutual_wolves','idol','copy_source','skills','knowledge',
    'team_attack_target','rescue_targets','wolf_attack_votes','submitted'];
const eventFields = ['extra_votes','event','seq','seat','sender','channel','text','window_id','phase','day','night','speaker','decision_id',
    'role','faction','target','paired_target','contains_wolf','skill','actor','targets','kind','round','votes','result','seats',
    'previous','holder','reason','user_id','skill_instance_id','source','helpers','selected_skill','direction','approved','acted','choice'];
export function fields(row: Fields, keys: string[]) {
    const result: Fields = {};
    for (const key of keys) if (key in row) result[key] = row[key];
    return result;
}
export function anonymousGift(row: Fields): Fields {
    return identifiesMerchantDonor(row) ? {...row,source:{origin:'granted'}} : row;
}

const reportFields = ['event','seq','kind','window_id','day','night'];
const skillFields = [...reportFields,'skill','skill_instance_id'];

/** Use the same disclosure rules for live reports, recalled events and a restored hand. */
export function visibleKnowledge(row: Fields): Fields {
    switch (row.kind) {
        case 'decision_choice': {
            const keys = [...reportFields,'phase','choice','decision_id','targets'];
            // Helpers know their invitation, never its issuer or the other helpers' answers.
            if (row.phase === 'collaboration') keys.push('target','helpers');
            else if (['death_skill','before_exile','after_vote','alchemy'].includes(String(row.phase)))
                keys.push('skill','skill_instance_id');
            const result = fields(row,keys);
            // Only accepting a pursuit or an induced explosion includes a seat chosen by the responder.
            if (row.choice !== 'accept' || (row.phase !== 'duel_pursuit' && row.phase !== 'induced_explosion'))
                result.targets = [];
            return result;
        }
        case 'skill_choice':
        case 'skill_acquired': {
            const extra = row.kind === 'skill_choice' ? ['targets','helpers','selected_skill','direction','automatic'] : ['duration'];
            const result = fields(anonymousGift(row),[...skillFields,'source',...extra]);
            if (object(result.source)) result.source = fields(result.source,['origin','seat']);
            return result;
        }
        case 'skill_triggered':
        case 'skill_received': return fields(row,skillFields);
        case 'team_vote_acquired': return fields(row,[...reportFields,'lost_skills']);
        case 'converted': return fields(row,reportFields);
        case 'dream_activity': return fields(row,[...reportFields,'target','acted']);
        case 'alchemy_wound': return fields(row,[...reportFields,'target']);
        case 'inheritance': return fields(row,[...reportFields,'target','role','faction']);
        default: return anonymousGift(fields(row,eventFields));
    }
}

export function visibleEvent(row: Fields): Fields {
    if (row.event === 'knowledge') return visibleKnowledge(row);
    if (row.event === 'bear_result') return fields(row,['event','seq','day','night','roared']);
    if (row.event === 'explosion_invitation') return fields(row,['event','seq','window_id','target']);
    if (row.event === 'induced_explosion') return fields(row,['event','seq','window_id','actor','target']);
    if (row.event === 'public_skill_used' && row.skill === 'awakened_charm')
        return {...fields(row,['event','seq','window_id','actor','skill']),targets:[]};
    return anonymousGift(fields(row,eventFields));
}

export function publicTable(board: Board) {
    return {speaker:board.speaker,speech:board.speech,sheriff:board.sheriff,badgeDiscarded:board.badge_discarded,
        candidates:board.candidates,vote:board.vote,bearRoared:board.bear_roared};
}
