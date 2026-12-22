import { randomInt, randomUUID } from 'node:crypto';
import { existsSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { INestApplication } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import request from 'supertest';
import type { App } from 'supertest/types';
import type { PrismaClient, SamantaDraft } from '../generated/prisma/client';
import { RoleCode } from '../generated/prisma/enums';
import { SAMANTA_USER_ID } from '../src/common/constants/system-users.constants';
import { MediaConfig } from '../src/media/media.config';
import { MessageProcessorService } from '../src/messaging/message-processor.service';
import { MessagesService } from '../src/messaging/messages.service';
import { OutboundMessagesService } from '../src/messaging/outbound-messages.service';
import { SamantaAutoService } from '../src/samanta/samanta-auto.service';
import type { DraftOutput } from '../src/samanta/samanta.provider';
import { samantaTestConfig, samantaTestProvider } from './samanta.cases';

// Uploaded photos go to a temporary MEDIA_DIR, never to the repository or the developer's
// uploads folder; the public base is the one a production .env would use. Only a path: the
// first upload creates it, so a run that filters these tests out leaves nothing behind.
const mediaDir = join(tmpdir(), `crm-media-it-${randomUUID()}`);
const mediaEnv: Record<string, string> = {
  MEDIA_DIR: mediaDir,
  MEDIA_PUBLIC_BASE_URL: 'https://api.example.test/media',
};
export const mediaTestConfig = new MediaConfig({
  get: (key: string) => mediaEnv[key],
} as unknown as ConfigService);

const JPEG = Buffer.concat([
  Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]),
  Buffer.from('JFIF\0'),
  Buffer.alloc(256, 7),
  Buffer.from([0xff, 0xd9]),
]);
const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from([0x00, 0x00, 0x00, 0x0d]),
  Buffer.from('IHDR'),
  Buffer.alloc(256, 9),
]);
const FILE_URL =
  /^https:\/\/api\.example\.test\/media\/catalog\/([0-9a-f-]{36}\.(?:jpg|png))$/;

interface Context {
  app: () => INestApplication;
  prisma: () => PrismaClient;
  server: () => App;
  auth: (role?: RoleCode) => string;
}
interface ItemImage {
  id: string;
  url: string;
  altTextEs: string | null;
  isPrimary: boolean;
  displayOrder: number;
}
interface ItemBody {
  id: string;
  images: ItemImage[];
}
// What the WhatsApp adapter POSTs to Graph.
interface MetaBody {
  type?: string;
  image?: unknown;
  [key: string]: unknown;
}
type DraftBody = SamantaDraft & {
  images: { itemId: string; name: string; url: string }[];
};

export function registerCatalogPhotoTests(c: Context) {
  describe('Fotos del catálogo: subida, servido público y envío por Samanta (Meta y OpenAI simulados)', () => {
    const db = () => c.prisma();
    const files = () =>
      existsSync(join(mediaDir, 'catalog'))
        ? readdirSync(join(mediaDir, 'catalog'))
        : [];
    const createItem = async (name = `Plato ${randomUUID().slice(0, 8)}`) => {
      const category = await db().commercialCategory.create({
        data: {
          nameEs: `Fotos ${randomUUID().slice(0, 8)}`,
          normalizedNameEs: `fotos ${randomUUID()}`,
        },
      });
      return db().commercialItem.create({
        data: {
          nameEs: name,
          normalizedName: name.toLowerCase(),
          categoryId: category.id,
          type: 'DISH',
          basePrice: '35.00',
          isActive: true,
          approvalStatus: 'APPROVED',
        },
      });
    };
    const upload = (
      itemId: string,
      buffer: Buffer,
      fields: Record<string, string> = {},
      role = RoleCode.ADMIN,
    ) => {
      let call = request(c.server())
        .post(`/commercial-items/${itemId}/images`)
        .set('Authorization', c.auth(role));
      for (const [key, value] of Object.entries(fields))
        call = call.field(key, value);
      return call.attach('file', buffer, 'foto.bin');
    };
    const fileOf = (url: string) => FILE_URL.exec(url)![1];

    // Meta answers every send; anything else that tries to leave the process fails.
    let fetcher: jest.SpyInstance;
    const metaBodies = () =>
      (fetcher.mock.calls as [string, RequestInit][])
        .filter(([url]) =>
          String(url).startsWith('https://graph.facebook.com/'),
        )
        .map(([, init]) => JSON.parse(init.body as string) as MetaBody);
    beforeAll(() => {
      fetcher = jest.spyOn(globalThis, 'fetch').mockImplementation((input) =>
        (input instanceof Request ? input.url : input.toString()).startsWith(
          'https://graph.facebook.com/',
        )
          ? Promise.resolve(
              new Response(
                JSON.stringify({
                  messages: [{ id: `wamid.${randomUUID()}` }],
                }),
                {
                  status: 200,
                  headers: { 'Content-Type': 'application/json' },
                },
              ),
            )
          : Promise.reject(new Error('Red bloqueada en la prueba')),
      );
    });
    afterAll(() => {
      fetcher.mockRestore();
      rmSync(mediaDir, { recursive: true, force: true });
    });
    beforeEach(() => fetcher.mockClear());

    // An inbound WhatsApp text, so the 24-hour window is open.
    const incoming = async (content = '¿Me muestras el lomo saltado?') => {
      const phone = `+519${randomInt(10000000, 99999999)}`;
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
      return {
        messageId: result.message.id,
        conversationId: result.message.conversationId,
        phone,
      };
    };
    // Sends whatever is still queued in the conversation, as the outbox worker would,
    // so that nothing is left for a background worker after the fetch double is gone.
    const flush = async (conversationId: string) => {
      await db().messagingOutbox.updateMany({
        where: { message: { conversationId }, status: 'PENDING' },
        data: { availableAt: new Date(0) },
      });
      const queued = await db().message.findMany({
        where: {
          conversationId,
          direction: 'OUTBOUND',
          status: { in: ['QUEUED', 'SENDING'] },
        },
        orderBy: { sequence: 'asc' },
      });
      for (const message of queued)
        await c.app().get(OutboundMessagesService).process(message.id);
    };
    const outbound = (conversationId: string) =>
      db().message.findMany({
        where: { conversationId, direction: 'OUTBOUND' },
        orderBy: { sequence: 'asc' },
        include: { attachments: true },
      });
    const adminId = async () =>
      (
        await db().user.findUniqueOrThrow({
          where: { email: 'admin@test.example' },
        })
      ).id;

    it('ADMIN sube JPEG y PNG: 200 con el elemento completo, la primera queda principal', async () => {
      const item = await createItem();
      const first = await upload(item.id, JPEG, { altTextEs: '  Vista  ' });
      expect(first.status).toBe(200);
      const body = first.body as ItemBody;
      const detail = await request(c.server())
        .get(`/commercial-items/${item.id}`)
        .set('Authorization', c.auth())
        .expect(200);
      // Same shape as GET /commercial-items/:id.
      expect(body).toEqual(detail.body);
      expect(body.images).toHaveLength(1);
      expect(body.images[0]).toMatchObject({
        isPrimary: true,
        altTextEs: 'Vista',
        displayOrder: 0,
      });
      expect(body.images[0].url).toMatch(FILE_URL);
      expect(files()).toContain(fileOf(body.images[0].url));

      const second = (
        await upload(item.id, PNG, { isPrimary: 'true' }).expect(200)
      ).body as ItemBody;
      expect(second.images).toHaveLength(2);
      const png = second.images.find((image) => image.url.endsWith('.png'))!;
      expect(png).toMatchObject({ isPrimary: true, displayOrder: 1 });
      expect(second.images.filter((image) => image.isPrimary)).toHaveLength(1);
      // Photos do not send an approved item back to DRAFT.
      expect(
        (
          await db().commercialItem.findUniqueOrThrow({
            where: { id: item.id },
          })
        ).approvalStatus,
      ).toBe('APPROVED');
    });

    it('rechaza archivos que no son JPEG/PNG, roles sin permiso y elementos inexistentes, sin dejar archivos', async () => {
      const item = await createItem();
      const before = files().length;
      const html = await upload(
        item.id,
        Buffer.from('<html><script>alert(1)</script></html>'),
      ).expect(400);
      expect((html.body as { message: string }).message).toBe(
        'La foto debe ser una imagen JPEG o PNG',
      );
      await request(c.server())
        .post(`/commercial-items/${item.id}/images`)
        .set('Authorization', c.auth())
        .field('altTextEs', 'sin archivo')
        .expect(400);
      await upload(item.id, JPEG, {}, RoleCode.OPERATOR).expect(403);
      await upload(item.id, JPEG, {}, RoleCode.OWNER).expect(403);
      await upload(randomUUID(), JPEG).expect(404);
      await request(c.server())
        .post(`/commercial-items/${item.id}/images`)
        .attach('file', JPEG, 'foto.jpg')
        .expect(401);
      expect(files()).toHaveLength(before);
      expect(
        await db().commercialItemImage.count({
          where: { commercialItemId: item.id },
        }),
      ).toBe(0);
    });

    it('máximo 5 fotos por elemento (409), sin escribir la sexta', async () => {
      const item = await createItem();
      for (let index = 0; index < 5; index++)
        await upload(item.id, index % 2 ? PNG : JPEG).expect(200);
      const before = files().length;
      const sixth = await upload(item.id, JPEG).expect(409);
      expect((sixth.body as { message: string }).message).toBe(
        'Máximo 5 fotos por servicio',
      );
      expect(files()).toHaveLength(before);
    });

    it('GET /media/catalog/:file es público, con caché y nosniff; 404 sin listar ni salir de la carpeta', async () => {
      const item = await createItem();
      const body = (await upload(item.id, PNG).expect(200)).body as ItemBody;
      const name = fileOf(body.images[0].url);
      const served = await request(c.server())
        .get(`/media/catalog/${name}`)
        .buffer(true)
        .parse((res, done) => {
          const chunks: Buffer[] = [];
          res.on('data', (chunk: Buffer) => chunks.push(chunk));
          res.on('end', () => done(null, Buffer.concat(chunks)));
        })
        .expect(200);
      expect(served.headers['content-type']).toBe('image/png');
      expect(served.headers['cache-control']).toBe('public, max-age=86400');
      expect(served.headers['x-content-type-options']).toBe('nosniff');
      expect(served.body).toEqual(PNG);
      for (const path of [
        `/media/catalog/${randomUUID()}.jpg`,
        '/media/catalog/',
        '/media/catalog/..%2F..%2Fpackage.json',
        '/media/catalog/%2e%2e%2f.env',
        `/media/catalog/${name.replace('.png', '.svg')}`,
      ])
        await request(c.server()).get(path).expect(404);
    });

    it('PATCH primary y DELETE: una sola principal; al borrar la principal pasa la siguiente y se borra el archivo', async () => {
      const item = await createItem();
      await upload(item.id, JPEG).expect(200);
      await upload(item.id, PNG).expect(200);
      const third = (await upload(item.id, JPEG).expect(200)).body as ItemBody;
      const [a, b, last] = third.images;
      expect(a.isPrimary).toBe(true);
      const promoted = (
        await request(c.server())
          .patch(`/commercial-items/${item.id}/images/${last.id}/primary`)
          .set('Authorization', c.auth())
          .expect(200)
      ).body as ItemBody;
      expect(
        promoted.images.filter((image) => image.isPrimary).map((i) => i.id),
      ).toEqual([last.id]);
      // Idempotent.
      await request(c.server())
        .patch(`/commercial-items/${item.id}/images/${last.id}/primary`)
        .set('Authorization', c.auth())
        .expect(200);
      await request(c.server())
        .patch(`/commercial-items/${item.id}/images/${randomUUID()}/primary`)
        .set('Authorization', c.auth())
        .expect(404);
      await request(c.server())
        .delete(`/commercial-items/${item.id}/images/${last.id}`)
        .set('Authorization', c.auth(RoleCode.OPERATOR))
        .expect(403);

      const removed = (
        await request(c.server())
          .delete(`/commercial-items/${item.id}/images/${last.id}`)
          .set('Authorization', c.auth())
          .expect(200)
      ).body as ItemBody;
      expect(removed.images.map((image) => image.id)).toEqual([a.id, b.id]);
      // The next one by order becomes the primary.
      expect(removed.images[0].isPrimary).toBe(true);
      expect(files()).not.toContain(fileOf(last.url));
      await request(c.server())
        .get(`/media/catalog/${fileOf(last.url)}`)
        .expect(404);
      await request(c.server())
        .delete(`/commercial-items/${item.id}/images/${last.id}`)
        .set('Authorization', c.auth())
        .expect(404);
    });

    it('un mensaje IMAGE pasa por la cola: idempotente, con su adjunto en la API y enviado como image.link', async () => {
      const row = await incoming();
      const author = await adminId();
      const service = c.app().get(OutboundMessagesService);
      const url = 'https://api.example.test/media/catalog/foto.jpg';
      const key = `photo-${randomUUID()}`;
      const queued = await service.queueImageMessage(
        row.conversationId,
        author,
        key,
        { url, caption: 'Lomo saltado', mimeType: 'image/jpeg' },
      );
      expect(queued).toMatchObject({
        type: 'IMAGE',
        status: 'QUEUED',
        content: 'Lomo saltado',
        attachments: [{ type: 'IMAGE', url, mimeType: 'image/jpeg' }],
      });
      // Same key and data: the same message. Other data: 409.
      await expect(
        service.queueImageMessage(row.conversationId, author, key, {
          url,
          caption: 'Lomo saltado',
        }),
      ).resolves.toMatchObject({ id: queued.id });
      await expect(
        service.queueImageMessage(row.conversationId, author, key, {
          url: 'https://api.example.test/media/catalog/otra.jpg',
          caption: 'Lomo saltado',
        }),
      ).rejects.toMatchObject({ status: 409 });
      await expect(
        service.queueImageMessage(row.conversationId, author, randomUUID(), {
          url: 'file:///etc/passwd',
        }),
      ).rejects.toMatchObject({ status: 400 });

      await flush(row.conversationId);
      const sent = await db().message.findUniqueOrThrow({
        where: { id: queued.id },
      });
      expect(sent).toMatchObject({ status: 'SENT', errorCode: null });
      expect(sent.externalMessageId).toMatch(/^wamid\./);
      expect(metaBodies()).toEqual([
        {
          messaging_product: 'whatsapp',
          to: row.phone.slice(1),
          type: 'image',
          image: { link: url, caption: 'Lomo saltado' },
        },
      ]);
      const page = await request(c.server())
        .get(`/conversations/${row.conversationId}/messages`)
        .set('Authorization', c.auth())
        .expect(200);
      const listed = (
        page.body as {
          data: {
            id: string;
            type: string;
            content: string | null;
            attachments: { type: string; url: string; mimeType: string }[];
          }[];
        }
      ).data.find((message) => message.id === queued.id);
      expect(listed).toMatchObject({
        type: 'IMAGE',
        content: 'Lomo saltado',
        attachments: [{ type: 'IMAGE', url, mimeType: 'image/jpeg' }],
      });
    });

    it('fuera de la ventana de 24 h no se encola una foto', async () => {
      const row = await incoming();
      await db().message.update({
        where: { id: row.messageId },
        data: { occurredAt: new Date(Date.now() - 25 * 3600000) },
      });
      await expect(
        c
          .app()
          .get(OutboundMessagesService)
          .queueImageMessage(
            row.conversationId,
            await adminId(),
            randomUUID(),
            { url: 'https://api.example.test/media/catalog/foto.jpg' },
          ),
      ).rejects.toMatchObject({ status: 409 });
    });

    it('borrador (modo sombra) con fotos: solo ids válidos; al aprobarlo salen el texto y luego las fotos', async () => {
      const item = await createItem('Lomo saltado');
      const photo = (await upload(item.id, JPEG).expect(200)).body as ItemBody;
      const hidden = await createItem('Plato oculto');
      await upload(hidden.id, PNG).expect(200);
      await db().commercialItem.update({
        where: { id: hidden.id },
        data: { isActive: false },
      });
      const noPhoto = await createItem('Sin foto');
      const row = await incoming();
      const reply: DraftOutput = {
        content: 'Claro, te envío la foto del lomo saltado.',
        intent: 'GENERAL',
        requiresHuman: false,
        missingFields: [],
        // A made-up id, a hidden item and one without photo are dropped.
        images: [item.id, randomUUID(), hidden.id, noPhoto.id],
        inputTokens: 50,
        outputTokens: 10,
      };
      samantaTestProvider.generate.mockResolvedValueOnce(reply);
      const base = `/conversations/${row.conversationId}/assistant-drafts`;
      const draft = (
        await request(c.server())
          .post(base)
          .set('Authorization', c.auth())
          .set('Idempotency-Key', randomUUID())
          .send({ sourceMessageId: row.messageId })
          .expect(201)
      ).body as DraftBody;
      const expected = [
        { itemId: item.id, name: 'Lomo saltado', url: photo.images[0].url },
      ];
      expect(draft).toMatchObject({
        status: 'READY',
        imageItemIds: [item.id],
        images: expected,
      });
      const list = (
        await request(c.server())
          .get(base)
          .set('Authorization', c.auth(RoleCode.OWNER))
          .expect(200)
      ).body as { data: DraftBody[] };
      expect(list.data[0].images).toEqual(expected);
      // Nothing leaves before a person approves.
      expect(await outbound(row.conversationId)).toHaveLength(0);

      const approved = (
        await request(c.server())
          .post(`${base}/${draft.id}/approve`)
          .set('Authorization', c.auth())
          .send({ revision: draft.revision })
          .expect(202)
      ).body as DraftBody;
      expect(approved).toMatchObject({ status: 'APPROVED', images: expected });
      // Approving again does not queue anything else.
      await request(c.server())
        .post(`${base}/${draft.id}/approve`)
        .set('Authorization', c.auth())
        .send({ revision: draft.revision })
        .expect(202);
      const messages = await outbound(row.conversationId);
      expect(messages.map((message) => message.type)).toEqual([
        'TEXT',
        'IMAGE',
      ]);
      expect(messages[0]).toMatchObject({
        id: approved.outboundMessageId,
        content: reply.content,
      });
      expect(messages[1]).toMatchObject({
        idempotencyKey: `samanta-${draft.id}-img1`,
        content: 'Lomo saltado',
        attachments: [{ type: 'IMAGE', url: photo.images[0].url }],
      });
      await flush(row.conversationId);
      expect(
        (await outbound(row.conversationId)).map((message) => message.status),
      ).toEqual(['SENT', 'SENT']);
      expect(metaBodies().map((body) => body.type)).toEqual(['text', 'image']);
      expect(metaBodies()[1].image).toEqual({
        link: photo.images[0].url,
        caption: 'Lomo saltado',
      });
    });

    describe('modo automático', () => {
      // Restored one by one: restoreAllMocks would also undo the fetch double.
      let replaced: { restore: () => void }[] = [];
      beforeEach(() => {
        replaced = [
          jest.replaceProperty(samantaTestConfig, 'autoEnabled', true),
          jest.replaceProperty(samantaTestConfig, 'autoSend', true),
        ];
      });
      afterEach(async () => {
        for (const property of replaced) property.restore();
        await db().samantaDraft.updateMany({
          where: { status: 'SCHEDULED' },
          data: { status: 'STALE' },
        });
      });

      it('responde y encola hasta 3 fotos después del texto, una sola vez', async () => {
        const items = await Promise.all(
          ['Anticucho', 'Ceviche', 'Causa', 'Rocoto relleno'].map((name) =>
            createItem(name),
          ),
        );
        for (const item of items) await upload(item.id, JPEG).expect(200);
        const row = await incoming('¿Tienen fotos de los platos?');
        // The background worker may get there first: either way the reply is scheduled.
        expect(['processed', 'terminal']).toContain(
          await c.app().get(MessageProcessorService).process(row.messageId),
        );
        samantaTestProvider.generate.mockResolvedValueOnce({
          content: 'Te comparto algunas fotos de nuestros platos.',
          intent: 'GENERAL',
          requiresHuman: false,
          missingFields: [],
          // parseImages keeps three; here the backend also checks each one.
          images: items.slice(0, 3).map((item) => item.id),
          inputTokens: 80,
          outputTokens: 20,
        });
        await db().samantaDraft.updateMany({
          where: { conversationId: row.conversationId, status: 'SCHEDULED' },
          data: { availableAt: new Date(0) },
        });
        const auto = c.app().get(SamantaAutoService);
        await auto.runOnce();
        await auto.runOnce();
        const [draft] = await db().samantaDraft.findMany({
          where: { conversationId: row.conversationId, mode: 'AUTO' },
        });
        expect(draft).toMatchObject({
          status: 'APPROVED',
          imageItemIds: items.slice(0, 3).map((item) => item.id),
        });
        const messages = await outbound(row.conversationId);
        expect(messages.map((message) => message.type)).toEqual([
          'TEXT',
          'IMAGE',
          'IMAGE',
          'IMAGE',
        ]);
        expect(messages.slice(1).map((m) => m.idempotencyKey)).toEqual([
          `samanta-auto-${draft.id}-img1`,
          `samanta-auto-${draft.id}-img2`,
          `samanta-auto-${draft.id}-img3`,
        ]);
        expect(messages.every((m) => m.authorUserId === SAMANTA_USER_ID)).toBe(
          true,
        );
        expect(messages.slice(1).map((m) => m.content)).toEqual([
          'Anticucho',
          'Ceviche',
          'Causa',
        ]);
        // The photos wait a moment in the outbox so the text goes first.
        const outbox = await db().messagingOutbox.findMany({
          where: { messageId: { in: messages.map((m) => m.id) } },
        });
        const at = new Map(outbox.map((o) => [o.messageId, o.availableAt]));
        for (const image of messages.slice(1))
          expect(at.get(image.id)!.getTime()).toBeGreaterThan(
            at.get(messages[0].id)!.getTime(),
          );
        await flush(row.conversationId);
        expect(
          (await outbound(row.conversationId)).every(
            (message) => message.status === 'SENT',
          ),
        ).toBe(true);
        expect(
          metaBodies().filter((body) => body.type === 'image'),
        ).toHaveLength(3);
      });
    });
  });
}
