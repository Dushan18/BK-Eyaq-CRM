import type { DraftOutput, ReservationAction } from './samanta.provider';
import { ConflictException, Logger } from '@nestjs/common';
import type { Prisma } from '../../generated/prisma/client';
import type { OutboundMessagesService } from '../messaging/outbound-messages.service';
import {
  draftFields,
  IMAGE_SEND_DELAY_MS,
  queueReplyImages,
  replyText,
  withImages,
} from './samanta-drafts';
import { replies } from './samanta-reservations';

const action = (extra: Partial<ReservationAction> = {}): ReservationAction => ({
  action: 'PROPOSE',
  language: 'es',
  date: '2026-11-20',
  time: '19:30',
  people: 4,
  service: null,
  specialRequirements: null,
  ...extra,
});
const output = (extra: Partial<DraftOutput> = {}): DraftOutput => ({
  content: '',
  intent: 'RESERVATION',
  requiresHuman: false,
  missingFields: [],
  reservation: action(),
  inputTokens: 10,
  outputTokens: 5,
  ...extra,
});

describe('Samanta: texto de respaldo cuando el modelo deja content vacío', () => {
  it('un content con texto se guarda tal cual', () => {
    expect(replyText(output({ content: 'Hola' }))).toBe('Hola');
  });
  it('vacío sin transferencia (modo sombra o borrador): respaldo neutro, nunca vacío', () => {
    const fields = draftFields(output());
    expect(fields.content).toBe(replies.es.emptyReply);
    expect(fields.content.trim()).not.toBe('');
    // The rest of the model's answer is kept as it came.
    expect(fields).toMatchObject({
      intent: 'RESERVATION',
      requiresHuman: false,
      inputTokens: 10,
      outputTokens: 5,
    });
  });
  it('vacío con requiresHuman: avisa que continúa una persona', () => {
    expect(replyText(output({ requiresHuman: true }))).toBe(
      replies.es.emptyHandOff,
    );
  });
  it('usa el idioma de la conversación y, sin acción, español', () => {
    expect(replyText(output({ reservation: action({ language: 'en' }) }))).toBe(
      replies.en.emptyReply,
    );
    expect(replyText(output({ reservation: undefined }))).toBe(
      replies.es.emptyReply,
    );
  });
  it.each(['es', 'en'] as const)(
    'en %s, ningún texto de respaldo confirma la reserva',
    (language) => {
      for (const text of [
        replies[language].emptyReply,
        replies[language].emptyHandOff,
      ])
        expect(text).not.toMatch(/confirmad|confirmed|registr/i);
    },
  );
});

describe('Samanta: fotos de una respuesta', () => {
  const A = '11111111-1111-4111-8111-111111111111';
  const B = '22222222-2222-4222-8222-222222222222';
  const C = '33333333-3333-4333-8333-333333333333';
  const conversationId = '44444444-4444-4444-8444-444444444444';
  const images = [
    { itemId: A, name: 'Lomo saltado', url: 'https://cdn.test/a.jpg' },
    { itemId: B, name: 'Ceviche', url: 'https://cdn.test/b.png' },
  ];
  afterEach(() => jest.restoreAllMocks());

  it('se encolan después del texto, con claves propias y una pequeña espera', async () => {
    const queueImageMessage = jest
      .fn()
      .mockResolvedValueOnce({ id: 'm1' })
      .mockResolvedValueOnce({ id: 'm2' });
    const outbound = {
      queueImageMessage,
    } as unknown as OutboundMessagesService;
    const tx = {} as Prisma.TransactionClient;
    await expect(
      queueReplyImages(
        tx,
        outbound,
        conversationId,
        'user',
        'samanta-d1',
        images,
      ),
    ).resolves.toEqual(['m1', 'm2']);
    expect(queueImageMessage.mock.calls).toEqual([
      [
        conversationId,
        'user',
        'samanta-d1-img1',
        { url: 'https://cdn.test/a.jpg', caption: 'Lomo saltado' },
        tx,
        { delayMs: IMAGE_SEND_DELAY_MS },
      ],
      [
        conversationId,
        'user',
        'samanta-d1-img2',
        { url: 'https://cdn.test/b.png', caption: 'Ceviche' },
        tx,
        { delayMs: IMAGE_SEND_DELAY_MS + 500 },
      ],
    ]);
  });

  it('una foto que el canal rechaza se omite sin perder las demás', async () => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const queueImageMessage = jest
      .fn()
      .mockRejectedValueOnce(new ConflictException('Ventana cerrada'))
      .mockResolvedValueOnce({ id: 'm2' });
    await expect(
      queueReplyImages(
        {} as Prisma.TransactionClient,
        { queueImageMessage } as unknown as OutboundMessagesService,
        conversationId,
        'user',
        'samanta-d1',
        images,
      ),
    ).resolves.toEqual(['m2']);
  });

  it('un error de base de datos no se oculta', async () => {
    const failure = new Error('P2034');
    await expect(
      queueReplyImages(
        {} as Prisma.TransactionClient,
        {
          queueImageMessage: jest.fn().mockRejectedValue(failure),
        } as unknown as OutboundMessagesService,
        conversationId,
        'user',
        'samanta-d1',
        images,
      ),
    ).rejects.toBe(failure);
  });

  it('el borrador devuelve images con nombre y URL, sin ids que ya no tienen foto', async () => {
    const findMany = jest.fn().mockResolvedValue([
      {
        id: A,
        nameEs: 'Lomo saltado',
        nameEn: null,
        images: [{ url: 'https://cdn.test/a.jpg' }],
      },
      // Visible but its photo was removed.
      { id: C, nameEs: 'Sopa', nameEn: null, images: [] },
    ]);
    const tx = {
      commercialItem: { findMany },
    } as unknown as Prisma.TransactionClient;
    const drafts = [
      { id: 'd1', imageItemIds: [A, B] },
      { id: 'd2', imageItemIds: [] },
      { id: 'd3', imageItemIds: [C, A] },
    ];
    await expect(withImages(tx, drafts)).resolves.toEqual([
      {
        id: 'd1',
        imageItemIds: [A, B],
        images: [
          { itemId: A, name: 'Lomo saltado', url: 'https://cdn.test/a.jpg' },
        ],
      },
      { id: 'd2', imageItemIds: [], images: [] },
      {
        id: 'd3',
        imageItemIds: [C, A],
        images: [
          { itemId: A, name: 'Lomo saltado', url: 'https://cdn.test/a.jpg' },
        ],
      },
    ]);
    // One query for every draft of the page.
    expect(findMany).toHaveBeenCalledTimes(1);
  });

  it('sin ids no consulta la base', async () => {
    const findMany = jest.fn();
    await expect(
      withImages(
        { commercialItem: { findMany } } as unknown as Prisma.TransactionClient,
        [{ id: 'd1', imageItemIds: [] }],
      ),
    ).resolves.toEqual([{ id: 'd1', imageItemIds: [], images: [] }]);
    expect(findMany).not.toHaveBeenCalled();
  });
});
