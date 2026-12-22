import { HttpException, Logger } from '@nestjs/common';
import type { Prisma } from '../../generated/prisma/client';
import type { OutboundMessagesService } from '../messaging/outbound-messages.service';
import type { DraftOutput } from './samanta.provider';
import { catalogImages, type CatalogImage } from './samanta-catalog';
import { replies } from './samanta-reservations';

const logger = new Logger('SamantaImages');
// Photos leave the outbox a moment after the reply's text, so that they usually arrive
// after it (the workers send in parallel; Meta does not promise the order either).
export const IMAGE_SEND_DELAY_MS = 2000;

// A draft as the API returns it: with the photos it would send (or sent), resolved
// against the catalogue now. An item hidden or without a photo since then drops out.
export async function withImages<T extends { imageItemIds: string[] }>(
  tx: Prisma.TransactionClient,
  drafts: T[],
): Promise<(T & { images: CatalogImage[] })[]> {
  const ids = [...new Set(drafts.flatMap((draft) => draft.imageItemIds))];
  const found = new Map(
    (await catalogImages(tx, ids)).map((image) => [image.itemId, image]),
  );
  return drafts.map((draft) => ({
    ...draft,
    images: draft.imageItemIds.flatMap((id) => {
      const image = found.get(id);
      return image ? [image] : [];
    }),
  }));
}

// Queues the photos of a reply right after its text, in the caller's transaction. Each one
// has its own key (<prefix>-img1..3), so a retried transaction or a repeated approval never
// sends a photo twice. A photo the channel refuses is skipped: the text has been queued
// already and the checks run before any write, so the transaction stays usable.
export async function queueReplyImages(
  tx: Prisma.TransactionClient,
  outbound: OutboundMessagesService,
  conversationId: string,
  authorUserId: string,
  keyPrefix: string,
  images: CatalogImage[],
) {
  const queued: string[] = [];
  for (const [index, image] of images.entries()) {
    try {
      const message = await outbound.queueImageMessage(
        conversationId,
        authorUserId,
        `${keyPrefix}-img${index + 1}`,
        { url: image.url, caption: image.name.slice(0, 1024) || null },
        tx,
        { delayMs: IMAGE_SEND_DELAY_MS + index * 500 },
      );
      queued.push(message.id);
    } catch (error) {
      if (!(error instanceof HttpException)) throw error;
      logger.warn(
        JSON.stringify({
          code: 'SAMANTA_IMAGE_NOT_QUEUED',
          conversationId,
          itemId: image.itemId,
          status: error.getStatus(),
        }),
      );
    }
  }
  return queued;
}

// Text for a reply whose content the model left empty (only allowed with a PROPOSE or
// CONFIRM action): what reaches a draft, a person or the customer is never empty and
// never says the reservation is confirmed. A sent summary or registration replaces it.
export function replyText(output: DraftOutput) {
  if (output.content.trim()) return output.content;
  const text = replies[output.reservation?.language ?? 'es'];
  return output.requiresHuman ? text.emptyHandOff : text.emptyReply;
}

// The model's answer as stored on a draft. `reservation` is an instruction for the
// backend, not a column: what it did is stored by the reservation flow.
export const draftFields = (output: DraftOutput) => ({
  content: replyText(output),
  intent: output.intent,
  requiresHuman: output.requiresHuman,
  missingFields: output.missingFields,
  inputTokens: output.inputTokens,
  outputTokens: output.outputTokens,
});

// Sequence of the newest message that changes what Samanta should answer: anything
// sent to the customer, or a customer message other than an unsupported one
// (reactions, stickers or audio arrive as OTHER and must not discard a reply).
export async function latestActivity(
  tx: Prisma.TransactionClient,
  conversationId: string,
) {
  const row = await tx.message.findFirst({
    where: {
      conversationId,
      OR: [
        { direction: 'OUTBOUND' },
        { direction: 'INBOUND', type: { not: 'OTHER' } },
      ],
    },
    orderBy: { sequence: 'desc' },
    select: { sequence: true },
  });
  return row?.sequence ?? 0;
}
export const utcDayStart = (now: Date) =>
  new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
// A call to OpenAI in progress; an expired one no longer holds a slot.
export const activeGeneration = (now: Date) => ({
  status: 'GENERATING' as const,
  generationExpiresAt: { gt: now },
});
// Samanta steps aside so the conversation shows up for a person. Returns the moment of
// the pause when this call paused the conversation, or null when it already was paused
// (then nothing changed and nobody is told again).
export async function handOff(
  tx: Prisma.TransactionClient,
  conversationId: string,
): Promise<Date | null> {
  const pausedAt = new Date();
  const { count } = await tx.conversation.updateMany({
    where: { id: conversationId, isAssistantPaused: false },
    data: {
      isAssistantPaused: true,
      assistantPauseReason: 'SAMANTA_HANDOFF',
      assistantPausedAt: pausedAt,
    },
  });
  return count ? pausedAt : null;
}
