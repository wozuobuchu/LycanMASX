import { identifiesMerchantDonor, type Board, type Fields } from '../../protocol/messages.ts';

export const handFields = ['seat','role','dealt_role','observed_role','faction','known_wolves','mutual_wolves','idol','copy_source','skills','knowledge',
    'team_attack_target','rescue_targets','wolf_attack_votes','submitted'];
export const eventFields = ['extra_votes','event','seq','seat','sender','channel','text','window_id','phase','day','night','speaker','decision_id',
    'role','faction','target','paired_target','contains_wolf','skill','actor','targets','kind','round','votes','result','seats',
    'previous','holder','reason','user_id','skill_instance_id','source','helpers','selected_skill','direction','approved'];
export function fields(row: Fields, keys: string[]) {
    const result: Fields = {};
    for (const key of keys) if (key in row) result[key] = row[key];
    return result;
}
export function anonymousGift(row: Fields): Fields {
    return identifiesMerchantDonor(row) ? {...row,source:{origin:'granted'}} : row;
}

export function publicTable(board: Board) {
    return {speaker:board.speaker,speech:board.speech,sheriff:board.sheriff,badgeDiscarded:board.badge_discarded,
        candidates:board.candidates,vote:board.vote,bearRoared:board.bear_roared};
}
