import type { PlainMessage, Translate } from '../i18n/index.ts';
import { t as translate } from '../i18n/ui.ts';
import { GameError } from '../protocol/messages.ts';
import type { ManagementState } from '../session/room-management.svelte';

export const managementKeys:Partial<Record<ManagementState,PlainMessage>> = {
    checking:'verifyingRoomAction',
    accepted:'roomActionConfirmed',
    unconfirmed:'unconfirmedCheckTheRoomBefore',
};

const errors:Record<string,PlainMessage> = {
    local_admin_required:'registerAdminLocallyOrVia', invalid_host:'enterAValidIPOr', invalid_port:'portMustBe165535', invalid_name:'nameMustUse116',
    disconnected:'disconnectedCheckServerAddress', timeout:'replyTimeout', busy:'serverBusyRetryLater',
    replaced:'identityOpenElsewhere', invalid_credentials:'temporaryIDExpiredRegisterAgain', session_expired:'idExpiredRegisterAgain',
    room_unavailable:'roomListChangedPickAgain', member_kicked:'removedChooseAnotherRoom', room_closed:'roomClosedPickAnother', room_full:'roomFullPickAnother',
    invalid_seat:'seatUnavailablePickAnother', seat_occupied:'seatTakenPickAnother', invalid_template:'invalidDeckOrRules',
    room_running:'onlyAvailableBetweenGames', role_not_in_deck:'lockedRoleMissingFromDeck',
    stale_configuration:'deckChangedPickRoleAgain', spectator_forbidden:'takeASeatFirst',
    unsupported_rule:'unsupportedRule', forbidden:'notPermitted', invalid_permission:'notPermitted',
    wrong_phase:'phaseChangedChooseAgain', invalid_target:'targetUnavailable', deadline_passed:'timeExpired',
    stale_window:'windowChanged', wrong_game:'gameChanged', duplicate_action:'submittedVerifying', invalid_command:'invalidArguments',
    message_too_large:'messageExceedsServerLimit', not_ready:'notReadyToStart', not_member:'notInRoom',
    already_in_room:'alreadyInRoom', cancelled:'actionCancelled', logged_out:'idRemoved', invalid_reply:'invalidServerReply',
    unconfirmed:'unconfirmed', verification_closed:'checkEndedReviewTableBefore', decision_closed:'decisionClosedContinuePlaying',
    retry_exhausted:'retryLimitReachedPickAgain', invalid_chat:'useValidTextUpTo',
};
export function reason(error:unknown, t:Translate=translate) {
    if (error instanceof Error && 'messageKey' in error) return t(error.messageKey as PlainMessage);
    if (error instanceof Error && !(error instanceof GameError)) return error.message;
    const code = error instanceof GameError ? error.code : String(error);
    if (error instanceof GameError && code === 'reconnecting') return t('reconnecting7', {attempt:error.detail.attempt});
    if (error instanceof GameError && code === 'invalid_template' && error.detail.reason === 'requires_good_and_wolves')
        return t('includeAtLeastOneVillager');
    const details = error instanceof GameError ? [error.detail.field, error.detail.reason].filter(Boolean).join(' ') : '';
    return (Object.hasOwn(errors,code) ? t(errors[code]) : t('otherError', {code})) + (details ? ' ' + details : '');
}
