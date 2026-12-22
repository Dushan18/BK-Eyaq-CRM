import { randomInt, randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import type { PrismaClient } from '../generated/prisma/client';
import { SAMANTA_USER_ID } from '../src/common/constants/system-users.constants';
import { templateFromStored } from '../src/messaging/channel-transport';
import { MessageProcessorService } from '../src/messaging/message-processor.service';
import { MessagesService } from '../src/messaging/messages.service';
import { MessagingTransactionService } from '../src/messaging/messaging-transaction.service';
import { OutboundMessagesService } from '../src/messaging/outbound-messages.service';
import { HandoffNoticeConfig } from '../src/owner-approval/handoff-notice.config';
import {
  handoffNoticeKey,
  HandoffNoticeService,
} from '../src/owner-approval/handoff-notice.service';
import { ownerConversation } from '../src/owner-approval/owner-conversation';
import { SamantaAutoService } from '../src/samanta/samanta-auto.service';
import {
  type DraftOutput,
  SamantaProviderError,
} from '../src/samanta/samanta.provider';
import { renderApprovedTemplate } from '../src/whatsapp/approved-templates';
import { WhatsAppAdapter } from '../src/whatsapp/whatsapp.adapter';
import { eventually } from './isolated-redis';
import { samantaTestConfig, samantaTestProvider } from './samanta.cases';

interface Context {
  app: () => INestApplication;
  prisma: () => PrismaClient;
}
// The owner of this suite only: its own contact and «Propietario» conversation.
const OWNER = '+51987000444';
const PANEL = 'https://panel.test.example';

// Samanta in automatic mode hands conversations to a person (simulated OpenAI) and the
// owner is told on WhatsApp through the real outbox, with WhatsApp simulated (the adapter
// is spied: nothing reaches Meta).
export function registerHandoffNoticeTests(c: Context) {
  describe('Aviso al propietario cuando Samanta pasa la conversación a una persona', () => {
    const db = () => c.prisma();
    const config = () => c.app().get(HandoffNoticeConfig);
    const adapter = () => c.app().get(WhatsAppAdapter);
    const auto = () => c.app().get(SamantaAutoService);
    const human: DraftOutput = {
      content: 'Te comunico con una persona del equipo.',
      intent: 'HUMAN',
      requiresHuman: true,
      missingFields: [],
      inputTokens: 10,
      outputTokens: 5,
    };
    const touched = new Set<string>();
    let previous: string | null;
    let ownerConversationId: string;
    let sendTemplate: jest.SpyInstance;
    beforeAll(async () => {
      previous = (
        await db().restaurantConfig.findUniqueOrThrow({
          where: { scope: 'GLOBAL' },
          select: { ownerWhatsappNumber: true },
        })
      ).ownerWhatsappNumber;
      await db().restaurantConfig.update({
        where: { scope: 'GLOBAL' },
        data: { ownerWhatsappNumber: OWNER },
      });
      ownerConversationId = await db().$transaction((tx) =>
        ownerConversation(tx, OWNER),
      );
      touched.add(ownerConversationId);
    });
    afterAll(async () => {
      await db().restaurantConfig.update({
        where: { scope: 'GLOBAL' },
        data: { ownerWhatsappNumber: previous },
      });
    });
    beforeEach(async () => {
      // Fixed here: the developer's .env never decides these tests.
      jest.replaceProperty(config(), 'enabled', true);
      jest.replaceProperty(config(), 'dailyLimit', 30);
      jest.replaceProperty(config(), 'template', 'aviso_atencion_personal');
      jest.replaceProperty(config(), 'language', 'es');
      jest.replaceProperty(config(), 'panelUrl', PANEL);
      jest.replaceProperty(samantaTestConfig, 'autoEnabled', true);
      jest.replaceProperty(samantaTestConfig, 'autoSend', true);
      samantaTestProvider.generate.mockReset().mockResolvedValue(human);
      const wamid = () => Promise.resolve(`wamid.${randomUUID()}`);
      sendTemplate = jest
        .spyOn(adapter(), 'sendTemplate')
        .mockImplementation(wamid);
      jest.spyOn(adapter(), 'sendMessage').mockImplementation(wamid);
      await closeOwnerWindow();
    });
    // Whatever is still queued is closed before the spies go: the background outbox
    // worker must never take it to the real adapter.
    afterEach(async () => {
      const pending = await db().message.findMany({
        where: {
          conversationId: { in: [...touched] },
          status: { in: ['QUEUED', 'SENDING'] },
        },
        select: { id: true },
      });
      for (const { id } of pending) {
        await db().message.update({
          where: { id },
          data: {
            status: 'FAILED',
            errorCode: 'TEST_CLEANUP',
            failedAt: new Date(),
            processingToken: null,
            processingUntil: null,
          },
        });
        await db().messagingOutbox.updateMany({
          where: { messageId: id },
          data: { status: 'FAILED', completedAt: new Date() },
        });
      }
      await db().samantaDraft.updateMany({
        where: { status: 'SCHEDULED' },
        data: { status: 'STALE' },
      });
      jest.restoreAllMocks();
    });

    // A customer's WhatsApp text, processed: Samanta schedules her reply.
    const say = async (
      content: string,
      phone = `+519${randomInt(10000000, 99999999)}`,
    ) => {
      const result = await c
        .app()
        .get(MessagesService)
        .ingestInboundMessage({
          channel: 'WHATSAPP',
          externalMessageId: `wamid.${randomUUID()}`,
          providerAccountId: '123',
          contact: { phone },
          type: 'TEXT',
          content,
          occurredAt: new Date().toISOString(),
        });
      await c.app().get(MessageProcessorService).process(result.message.id);
      touched.add(result.message.conversationId);
      return {
        conversationId: result.message.conversationId,
        customerId: result.customer.id,
        phone,
      };
    };
    type Said = Awaited<ReturnType<typeof say>>;
    // Samanta answers now (skips the wait that groups messages).
    const answer = async (row: Said) => {
      await db().samantaDraft.updateMany({
        where: { conversationId: row.conversationId, status: 'SCHEDULED' },
        data: { availableAt: new Date(0) },
      });
      await auto().runOnce();
    };
    const conversation = (row: Said) =>
      db().conversation.findUniqueOrThrow({
        where: { id: row.conversationId },
      });
    const notices = (row: Said) =>
      db().message.findMany({
        where: {
          conversationId: ownerConversationId,
          idempotencyKey: { startsWith: `handoff-${row.conversationId}` },
        },
        orderBy: { sequence: 'asc' },
      });
    const repliesTo = (row: Said) =>
      db().message.count({
        where: {
          conversationId: row.conversationId,
          direction: 'OUTBOUND',
          authorUserId: SAMANTA_USER_ID,
        },
      });
    const ownerInbound = {
      direction: 'INBOUND' as const,
      recipientPhone: OWNER,
    };
    const closeOwnerWindow = () =>
      db().message.updateMany({
        where: { conversationId: ownerConversationId, ...ownerInbound },
        data: { occurredAt: new Date(Date.now() - 25 * 3600 * 1000) },
      });
    // The owner wrote a moment ago (stored directly: nothing processes it).
    const openOwnerWindow = () =>
      db().$transaction(async (tx) => {
        const { lastSequence } = await tx.conversation.update({
          where: { id: ownerConversationId },
          data: { lastSequence: { increment: 1 }, lastMessageAt: new Date() },
        });
        await tx.message.create({
          data: {
            conversationId: ownerConversationId,
            channel: 'WHATSAPP',
            sequence: lastSequence,
            status: 'PROCESSED',
            type: 'TEXT',
            content: 'Hola',
            externalMessageId: `wamid.${randomUUID()}`,
            providerAccountId: '123',
            occurredAt: new Date(),
            receivedAt: new Date(),
            processedAt: new Date(),
            ...ownerInbound,
          },
        });
      });
    const handedOff = async (row: Said) => {
      expect(await conversation(row)).toMatchObject({
        isAssistantPaused: true,
        assistantPauseReason: 'SAMANTA_HANDOFF',
      });
      // The customer still gets Samanta's reply.
      expect(await repliesTo(row)).toBe(1);
    };

    it('ventana del dueño cerrada: encola la plantilla con los 4 parámetros y el botón de la conversación', async () => {
      const row = await say('Quiero hablar con alguien,\n\tpor favor');
      await db().customer.update({
        where: { id: row.customerId },
        data: { firstName: 'Rosa', lastName: 'Quispe' },
      });
      await answer(row);
      await handedOff(row);
      const paused = await conversation(row);
      const [notice, ...others] = await notices(row);
      expect(others).toHaveLength(0);
      const parameters = [
        'Rosa Quispe',
        'WhatsApp',
        'El cliente pidió hablar con una persona',
        'Quiero hablar con alguien, por favor',
      ];
      expect(notice).toMatchObject({
        conversationId: ownerConversationId,
        direction: 'OUTBOUND',
        type: 'TEXT',
        authorUserId: SAMANTA_USER_ID,
        recipientPhone: OWNER,
        templateName: 'aviso_atencion_personal',
        templateLanguage: 'es',
        idempotencyKey: handoffNoticeKey(
          row.conversationId,
          paused.assistantPausedAt!,
        ),
        content: renderApprovedTemplate('handoffNotice', parameters),
      });
      expect(templateFromStored(notice.templateParameters)).toEqual({
        parameters,
        urlButtonParameter: row.conversationId,
      });
      // The owner's conversation stays paused for Samanta.
      expect(
        await db().conversation.findUniqueOrThrow({
          where: { id: ownerConversationId },
        }),
      ).toMatchObject({
        isAssistantPaused: true,
        assistantPauseReason: 'MANUAL',
      });
      // What WhatsApp receives: the body parameters and the URL button's.
      await eventually(async () => {
        await db().messagingOutbox.updateMany({
          where: { messageId: notice.id, status: 'PENDING' },
          data: { availableAt: new Date(0) },
        });
        await c.app().get(OutboundMessagesService).process(notice.id);
        const sent = await db().message.findUniqueOrThrow({
          where: { id: notice.id },
        });
        return sent.status === 'SENT';
      });
      expect(sendTemplate).toHaveBeenCalledWith(
        { recipientPhone: OWNER, recipientExternalId: null },
        {
          name: 'aviso_atencion_personal',
          language: 'es',
          parameters,
          urlButtonParameter: row.conversationId,
        },
      );
    });

    it('mientras siga pausada no vuelve a avisar, ni por mensajes nuevos ni por otro traspaso', async () => {
      const row = await say('Necesito a una persona');
      await answer(row);
      expect(await notices(row)).toHaveLength(1);
      await say('¿Hola? ¿Alguien?', row.phone);
      await answer(row);
      expect(samantaTestProvider.generate).toHaveBeenCalledTimes(1);
      // A second handoff of the same pause changes nothing and tells nobody.
      await expect(
        c
          .app()
          .get(MessagingTransactionService)
          .run((tx) =>
            c
              .app()
              .get(HandoffNoticeService)
              .handOff(tx, row.conversationId, 'MISSING_INFORMATION'),
          ),
      ).resolves.toBeNull();
      expect(await notices(row)).toHaveLength(1);
    });

    it('ventana del dueño abierta: texto libre gratuito con el enlace a la conversación', async () => {
      await openOwnerWindow();
      const row = await say('Quiero cancelar mi reserva del sábado');
      samantaTestProvider.generate.mockResolvedValue({
        ...human,
        intent: 'CANCELLATION',
      });
      await answer(row);
      await handedOff(row);
      const [notice] = await notices(row);
      expect(notice).toMatchObject({
        type: 'TEXT',
        templateName: null,
        templateParameters: [],
        recipientPhone: OWNER,
        authorUserId: SAMANTA_USER_ID,
      });
      expect(notice.content).toBe(
        [
          'Cliente necesita atención',
          '',
          'El cliente sin nombre necesita que una persona lo atienda por WhatsApp. Samanta dejó de responder en esa conversación.',
          '',
          'Motivo: El cliente quiere cambiar o cancelar una reserva',
          'Último mensaje del cliente: "Quiero cancelar mi reserva del sábado"',
          '',
          `Abrir conversación: ${PANEL}/bandeja?c=${row.conversationId}`,
        ].join('\n'),
      );
    });

    it('si no se pudo generar la respuesta, el motivo lo dice', async () => {
      samantaTestProvider.generate.mockRejectedValue(
        new SamantaProviderError('AI_TIMEOUT'),
      );
      const row = await say('¿Tienen estacionamiento?');
      await answer(row);
      expect(await conversation(row)).toMatchObject({
        isAssistantPaused: true,
        assistantPauseReason: 'SAMANTA_HANDOFF',
      });
      const [notice] = await notices(row);
      expect(templateFromStored(notice.templateParameters).parameters[2]).toBe(
        'No se pudo generar la respuesta automática',
      );
    });

    it('sin número del dueño: el traspaso ocurre igual, sin aviso', async () => {
      await db().restaurantConfig.update({
        where: { scope: 'GLOBAL' },
        data: { ownerWhatsappNumber: null },
      });
      try {
        const row = await say('Quiero hablar con el encargado');
        await answer(row);
        await handedOff(row);
        expect(await notices(row)).toHaveLength(0);
      } finally {
        await db().restaurantConfig.update({
          where: { scope: 'GLOBAL' },
          data: { ownerWhatsappNumber: OWNER },
        });
      }
    });

    it('con el aviso apagado no se encola nada', async () => {
      jest.replaceProperty(config(), 'enabled', false);
      const before = await db().message.count({
        where: { conversationId: ownerConversationId },
      });
      const row = await say('Quiero hablar con alguien');
      await answer(row);
      await handedOff(row);
      expect(
        await db().message.count({
          where: { conversationId: ownerConversationId },
        }),
      ).toBe(before);
    });

    it('alcanzado el tope diario, el traspaso ocurre sin aviso', async () => {
      const today = await db().message.count({
        where: {
          conversationId: ownerConversationId,
          idempotencyKey: { startsWith: 'handoff-' },
        },
      });
      expect(today).toBeGreaterThan(0);
      jest.replaceProperty(config(), 'dailyLimit', today);
      const row = await say('Quiero hablar con alguien');
      await answer(row);
      await handedOff(row);
      expect(await notices(row)).toHaveLength(0);
      // One more allowed: the next handoff is announced again.
      jest.replaceProperty(config(), 'dailyLimit', today + 1);
      const next = await say('Necesito a una persona');
      await answer(next);
      expect(await notices(next)).toHaveLength(1);
    });
  });
}
