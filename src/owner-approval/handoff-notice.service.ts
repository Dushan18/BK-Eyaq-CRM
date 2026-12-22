import {
  ConflictException,
  HttpException,
  Injectable,
  Logger,
} from '@nestjs/common';
import type { Prisma } from '../../generated/prisma/client';
import type { MessageType } from '../../generated/prisma/enums';
import { normalizeContact } from '../common/contact-normalization';
import { SAMANTA_USER_ID } from '../common/constants/system-users.constants';
import { prismaCode } from '../messaging/messaging-transaction.service';
import { OutboundMessagesService } from '../messaging/outbound-messages.service';
import {
  HANDOFF_REASONS,
  type HandoffReason,
} from '../samanta/handoff-reasons';
import { handOff, utcDayStart } from '../samanta/samanta-drafts';
import { renderApprovedTemplate } from '../whatsapp/approved-templates';
import { HandoffNoticeConfig } from './handoff-notice.config';
import { CHANNEL } from './owner-approval.service';
import { ownerConversation } from './owner-conversation';

// Idempotency keys of the notices: handoff-<conversation>-<pause, base 36>.
export const HANDOFF_KEY_PREFIX = 'handoff-';
export const handoffNoticeKey = (conversationId: string, pausedAt: Date) =>
  `${HANDOFF_KEY_PREFIX}${conversationId}-${pausedAt.getTime().toString(36)}`;
const LAST_MESSAGE_MAX = 200;
const NAME_MAX = 60;
// What stands for a customer message that is not text.
const NOT_TEXT: Record<MessageType, string> = {
  TEXT: '(mensaje vacío)',
  IMAGE: '(imagen)',
  FILE: '(archivo)',
  OTHER: '(mensaje no compatible)',
};

// A template parameter as Meta accepts it: one line, no tabs, no runs of spaces, never
// empty, and at most `max` characters (an ellipsis marks a cut).
export function templateParameter(value: string | null | undefined, max = 200) {
  const flat = (value ?? '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!flat) return '-';
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
}

export interface HandoffNoticeSource {
  customerName: string;
  channel: string;
  reason: HandoffReason;
  lastMessage: { type: MessageType; content: string | null } | null;
}
// The 4 body parameters of aviso_atencion_personal, in order.
export function handoffNoticeParameters(source: HandoffNoticeSource) {
  const last = source.lastMessage;
  return [
    templateParameter(source.customerName || 'sin nombre', NAME_MAX),
    templateParameter(source.channel),
    HANDOFF_REASONS[source.reason],
    last
      ? last.type === 'TEXT' && last.content?.trim()
        ? templateParameter(last.content, LAST_MESSAGE_MAX)
        : NOT_TEXT[last.type]
      : '(sin mensajes)',
  ];
}
// The same notice as a free text, for an open 24-hour window (no template, no charge).
export function handoffNoticeText(
  parameters: string[],
  panelUrl: string,
  conversationId: string,
) {
  const [name, channel, reason, last] = parameters;
  return [
    'Cliente necesita atención',
    '',
    `El cliente ${name} necesita que una persona lo atienda por ${channel}. Samanta dejó de responder en esa conversación.`,
    '',
    `Motivo: ${reason}`,
    `Último mensaje del cliente: "${last}"`,
    '',
    `Abrir conversación: ${panelUrl}/bandeja?c=${conversationId}`,
  ].join('\n');
}

export type HandoffNoticeResult =
  { messageId: string; mode: 'TEXT' | 'TEMPLATE' } | { skipped: string };

// Tells the owner, on their personal WhatsApp (RestaurantConfig.ownerWhatsappNumber, the
// same «Propietario» conversation as M9), that Samanta handed a conversation to a person.
// Queued in the handoff's own transaction through the regular outbox: free text with
// the owner's 24-hour window open, the approved template otherwise. A notice that cannot
// be queued never undoes the handoff: it is skipped and logged with a code.
@Injectable()
export class HandoffNoticeService {
  private readonly logger = new Logger(HandoffNoticeService.name);
  constructor(
    private readonly config: HandoffNoticeConfig,
    private readonly outbound: OutboundMessagesService,
  ) {}

  // Samanta steps aside (handOff) and, only when this call paused the conversation, the
  // owner is told once; a conversation already paused is not announced again.
  async handOff(
    tx: Prisma.TransactionClient,
    conversationId: string,
    reason: HandoffReason,
  ) {
    const pausedAt = await handOff(tx, conversationId);
    if (pausedAt) await this.notify(tx, conversationId, pausedAt, reason);
    return pausedAt;
  }

  async notify(
    tx: Prisma.TransactionClient,
    conversationId: string,
    pausedAt: Date,
    reason: HandoffReason,
  ): Promise<HandoffNoticeResult | null> {
    if (!this.config.enabled) return null;
    // Whatever fails while queueing (a database error included) is undone back to here
    // and the handoff goes on. Only a serialization conflict propagates: the whole
    // transaction is retried, handoff and notice together.
    await tx.$executeRaw`SAVEPOINT handoff_notice`;
    let result: HandoffNoticeResult;
    try {
      result = await this.queue(tx, conversationId, pausedAt, reason);
      await tx.$executeRaw`RELEASE SAVEPOINT handoff_notice`;
    } catch (error) {
      await tx.$executeRaw`ROLLBACK TO SAVEPOINT handoff_notice`;
      if (prismaCode(error) === 'P2034') throw error;
      result = { skipped: 'ERROR' };
    }
    if ('skipped' in result)
      this.logger.warn(
        JSON.stringify({
          code: 'HANDOFF_NOTIFY_SKIPPED',
          conversationId,
          handoff: reason,
          reason: result.skipped,
        }),
      );
    else
      this.logger.log(
        JSON.stringify({
          code: 'HANDOFF_NOTIFY_QUEUED',
          conversationId,
          handoff: reason,
          messageId: result.messageId,
          mode: result.mode,
        }),
      );
    return result;
  }

  private async queue(
    tx: Prisma.TransactionClient,
    conversationId: string,
    pausedAt: Date,
    reason: HandoffReason,
  ): Promise<HandoffNoticeResult> {
    const skip = (code: string) => ({ skipped: code });
    const conversation = await tx.conversation.findUnique({
      where: { id: conversationId },
      select: {
        channel: true,
        customer: {
          select: {
            firstName: true,
            lastName: true,
            whatsappProfileName: true,
            normalizedPhone: true,
          },
        },
      },
    });
    if (!conversation) return skip('NO_CONVERSATION');
    const restaurant = await tx.restaurantConfig.findUnique({
      where: { scope: 'GLOBAL' },
      select: { ownerWhatsappNumber: true },
    });
    if (!restaurant?.ownerWhatsappNumber) return skip('OWNER_NOT_CONFIGURED');
    let ownerPhone: string | null = null;
    try {
      ownerPhone = normalizeContact({
        phone: restaurant.ownerWhatsappNumber,
      }).normalizedPhone;
    } catch (error) {
      if (!(error instanceof HttpException)) throw error;
    }
    if (!ownerPhone) return skip('OWNER_NUMBER_INVALID');
    // The owner testing Samanta from their own phone: nobody else to tell.
    if (conversation.customer.normalizedPhone === ownerPhone)
      return skip('OWNER_CONVERSATION');
    if (!this.outbound.canSendTemplates('WHATSAPP'))
      return skip('WHATSAPP_DISABLED');
    const existing = await tx.conversation.findFirst({
      where: { channel: 'WHATSAPP', customer: { normalizedPhone: ownerPhone } },
      select: { id: true },
    });
    if (
      existing &&
      (await tx.message.count({
        where: {
          conversationId: existing.id,
          idempotencyKey: { startsWith: HANDOFF_KEY_PREFIX },
          createdAt: { gte: utcDayStart(new Date()) },
        },
      })) >= this.config.dailyLimit
    )
      return skip('DAILY_LIMIT');
    const lastMessage = await tx.message.findFirst({
      where: { conversationId, direction: 'INBOUND' },
      orderBy: { sequence: 'desc' },
      select: { type: true, content: true },
    });
    const { customer } = conversation;
    const parameters = handoffNoticeParameters({
      customerName:
        [customer.firstName, customer.lastName].filter(Boolean).join(' ') ||
        customer.whatsappProfileName ||
        '',
      channel: CHANNEL[conversation.channel],
      reason,
      lastMessage,
    });
    const ownerConversationId = await ownerConversation(tx, ownerPhone);
    const key = handoffNoticeKey(conversationId, pausedAt);
    // The outbox checks run before any write: a refusal leaves the transaction usable.
    let open = true;
    try {
      await this.outbound.assertCanReply(tx, ownerConversationId);
    } catch (error) {
      if (!(error instanceof HttpException)) throw error;
      if (!(error instanceof ConflictException))
        return skip('OWNER_UNREACHABLE');
      open = false;
    }
    try {
      const message = open
        ? await this.outbound.queueOutboundMessage(
            ownerConversationId,
            SAMANTA_USER_ID,
            key,
            {
              type: 'TEXT',
              content: handoffNoticeText(
                parameters,
                this.config.panelUrl,
                conversationId,
              ),
            },
            tx,
          )
        : await this.outbound.queueTemplateMessage(
            ownerConversationId,
            SAMANTA_USER_ID,
            key,
            {
              name: this.config.template,
              language: this.config.language,
              parameters,
              urlButtonParameter: conversationId,
              content: renderApprovedTemplate('handoffNotice', parameters),
            },
            tx,
          );
      return { messageId: message.id, mode: open ? 'TEXT' : 'TEMPLATE' };
    } catch (error) {
      if (!(error instanceof HttpException)) throw error;
      return skip('NOT_QUEUED');
    }
  }
}
