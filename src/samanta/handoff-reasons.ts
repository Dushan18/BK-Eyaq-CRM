import type { DraftOutput } from './samanta.provider';
import type { ReservationOutcome } from './samanta-reservations';

// Why Samanta handed a conversation to a person: a closed list, in the words the owner
// reads in the WhatsApp notice ({{3}} of aviso_atencion_personal). Logs carry the code.
export const HANDOFF_REASONS = {
  CUSTOMER_ASKED_PERSON: 'El cliente pidió hablar con una persona',
  RESERVATION_CHANGE: 'El cliente quiere cambiar o cancelar una reserva',
  RESERVATION_HELP: 'El cliente necesita ayuda con su reserva',
  CHANGE_TO_COORDINATE: 'Hay un cambio de reserva por coordinar con el cliente',
  MISSING_INFORMATION: 'Samanta no tenía la información para responder',
  AUTO_REPLY_FAILED: 'No se pudo generar la respuesta automática',
  REPLY_NOT_SENT: 'No se pudo enviar la respuesta automática',
  DAILY_LIMIT: 'Samanta llegó a su límite diario de respuestas',
  CONVERSATION_LIMIT:
    'Samanta llegó a su límite de respuestas por hora en esta conversación',
} as const;
export type HandoffReason = keyof typeof HANDOFF_REASONS;

// A reply that hands over (requiresHuman, or a reservation outcome that needs a person).
export function replyHandoffReason(
  output: Pick<DraftOutput, 'intent'>,
  outcome?: Pick<ReservationOutcome, 'code' | 'handOff'>,
): HandoffReason {
  if (outcome?.handOff)
    // ALREADY_DECIDED with a change the restaurant proposed; NO_PROPOSAL: a "yes" with
    // no summary to confirm.
    return outcome.code === 'ALREADY_DECIDED'
      ? 'CHANGE_TO_COORDINATE'
      : 'RESERVATION_HELP';
  switch (output.intent) {
    case 'HUMAN':
      return 'CUSTOMER_ASKED_PERSON';
    case 'CANCELLATION':
      return 'RESERVATION_CHANGE';
    case 'RESERVATION':
      return 'RESERVATION_HELP';
    default:
      return 'MISSING_INFORMATION';
  }
}

// An automatic reply that could not be produced or sent (the draft's errorCode).
export function failureHandoffReason(errorCode: string): HandoffReason {
  switch (errorCode) {
    case 'AUTO_DAILY_LIMIT':
      return 'DAILY_LIMIT';
    case 'AUTO_CONVERSATION_LIMIT':
      return 'CONVERSATION_LIMIT';
    case 'AUTO_SEND_REJECTED':
      return 'REPLY_NOT_SENT';
    default:
      // AI_* (OpenAI), AUTO_EXPIRED, AUTO_INTERNAL_ERROR, AI_CONTEXT_UNAVAILABLE...
      return 'AUTO_REPLY_FAILED';
  }
}
