import type { Prisma } from '../../generated/prisma/client';
import { normalizeContact } from '../common/contact-normalization';
import { CRM_NOTE } from '../common/crm-note';

// The owner's WhatsApp conversation (M9.1, and the handoff notices). The owner is not a
// customer, but every message belongs to a conversation of a contact: one contact for the
// owner's number, with Samanta paused so that she never answers the owner.
export async function ownerConversation(
  tx: Prisma.TransactionClient,
  ownerNumber: string,
) {
  const contact = normalizeContact({ phone: ownerNumber });
  const customer =
    (await tx.customer.findUnique({
      where: { normalizedPhone: contact.normalizedPhone! },
      select: { id: true },
    })) ??
    (await tx.customer.create({
      data: {
        firstName: 'Propietario',
        phone: contact.phone,
        phoneCountry: contact.phoneCountry,
        normalizedPhone: contact.normalizedPhone,
        sourceChannel: 'WHATSAPP',
        notes: `${CRM_NOTE}número del propietario para aprobar reservas por WhatsApp; no es un cliente.`,
      },
      select: { id: true },
    }));
  const conversation = await tx.conversation.upsert({
    where: {
      customerId_channel: { customerId: customer.id, channel: 'WHATSAPP' },
    },
    create: {
      customerId: customer.id,
      channel: 'WHATSAPP',
      isAssistantPaused: true,
      assistantPauseReason: 'MANUAL',
      assistantPausedAt: new Date(),
    },
    update: {},
    select: { id: true, isAssistantPaused: true },
  });
  if (!conversation.isAssistantPaused)
    await tx.conversation.update({
      where: { id: conversation.id },
      data: {
        isAssistantPaused: true,
        assistantPauseReason: 'MANUAL',
        assistantPausedAt: new Date(),
      },
    });
  return conversation.id;
}
