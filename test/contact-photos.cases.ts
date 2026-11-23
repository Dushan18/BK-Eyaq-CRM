import { randomInt, randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import type { App } from 'supertest/types';
import type { PrismaClient } from '../generated/prisma/client';
import type { ContactChannel } from '../generated/prisma/enums';
import { ContactPhotosConfig } from '../src/contact-photos/contact-photos.config';
import { ContactPhotosService } from '../src/contact-photos/contact-photos.service';
import { MessageProcessorService } from '../src/messaging/message-processor.service';
import { MessagesService } from '../src/messaging/messages.service';

interface Context {
  app: () => INestApplication;
  prisma: () => PrismaClient;
  server: () => App;
  auth: () => string;
}
const HOUR = 3600 * 1000;
const hex = (date: Date) => Math.floor(date.getTime() / 1000).toString(16);
const photo = (host: string, expires: Date) =>
  `https://${host}/v/t51/${randomUUID()}.jpg?oe=${hex(expires)}`;
type Reply = {
  status: number;
  body?: unknown;
  headers?: Record<string, string>;
};

// Profile photos with PostgreSQL and the real API; Meta's User Profile API is a fake fetch
// that only answers "GET /<id>?fields=profile_pic" and lets every other call through.
// The service's timer is off (CONTACT_PHOTOS_ENABLED is unset): runOnce() is called here.
export function registerContactPhotoTests(c: Context) {
  describe('Fotos de perfil de Instagram y Messenger (Meta simulado)', () => {
    const db = () => c.prisma();
    const service = () => c.app().get(ContactPhotosService);
    const replies = new Map<string, Reply | (() => Reply)>();
    // Lookups of this test's identities only: a pass may also refresh rows of other tests.
    const calls: string[] = [];
    const mine = new Set<string>();
    const realFetch = globalThis.fetch;
    let fallback: Reply = { status: 200, body: {} };

    beforeEach(async () => {
      const config = c.app().get(ContactPhotosConfig);
      jest.replaceProperty(config, 'enabled', true);
      jest.replaceProperty(config, 'channels', ['INSTAGRAM', 'FACEBOOK']);
      // 120 lookups per pass: rows left by earlier tests never crowd this test's out.
      jest.replaceProperty(config, 'perMinute', 120);
      jest.replaceProperty(config, 'tickMs', 60000);
      // The service is shared by every test: a 429 pause must not outlive its test.
      (
        service() as unknown as { pausedUntil: Map<string, number> }
      ).pausedUntil.clear();
      replies.clear();
      mine.clear();
      calls.length = 0;
      fallback = { status: 200, body: {} };
      jest
        .spyOn(globalThis, 'fetch')
        .mockImplementation(async (input, init) => {
          const url = new URL(
            typeof input === 'string' || input instanceof URL
              ? input
              : input.url,
          );
          const match = /^\/v\d+\.\d+\/(\d+)$/.exec(url.pathname);
          if (
            url.hostname !== 'graph.facebook.com' ||
            !match ||
            url.searchParams.get('fields') !== 'profile_pic'
          )
            return realFetch(input, init);
          const id = match[1];
          if (mine.has(id)) calls.push(id);
          // The token goes in the header, never in the URL.
          expect(url.search).not.toContain('token');
          expect(new Headers(init?.headers).get('authorization')).toMatch(
            /^Bearer fake-/,
          );
          const entry = replies.get(id) ?? { ...fallback, body: { id } };
          const reply = typeof entry === 'function' ? entry() : entry;
          return new Response(
            reply.body === undefined ? '' : JSON.stringify(reply.body),
            { status: reply.status, headers: reply.headers },
          );
        });
      // Customers left by other suites get "no photo" now, so each test only sees its own.
      while ((await service().runOnce()) > 0);
      calls.length = 0;
    });

    // A customer writing on Instagram (account 789) or Messenger (page 321).
    const write = async (channel: ContactChannel, externalId: string) => {
      const result = await c
        .app()
        .get(MessagesService)
        .ingestInboundMessage({
          channel,
          externalMessageId:
            channel === 'WHATSAPP'
              ? `wamid.${randomUUID()}`
              : `${Date.now()}${randomInt(100000, 999999)}`,
          providerAccountId:
            channel === 'INSTAGRAM'
              ? '789'
              : channel === 'FACEBOOK'
                ? '321'
                : '123',
          contact:
            channel === 'WHATSAPP' ? { phone: externalId } : { externalId },
          type: 'TEXT',
          content: 'Hola',
          occurredAt: new Date().toISOString(),
        });
      await c.app().get(MessageProcessorService).process(result.message.id);
      const conversation = await db().conversation.findUniqueOrThrow({
        where: { id: result.message.conversationId },
        select: { id: true, customerId: true },
      });
      return conversation;
    };
    const id = () => {
      const value = `${randomInt(100000000, 999999999)}${randomInt(1000, 9999)}`;
      mine.add(value);
      return value;
    };
    const row = (customerId: string) =>
      db().contactProfilePhoto.findUnique({ where: { customerId } });
    const apiCustomer = async (customerId: string) =>
      (
        await request(c.server())
          .get(`/customers/${customerId}`)
          .set('Authorization', c.auth())
          .expect(200)
      ).body as {
        profilePhoto: { url: string | null; expiresAt: string | null } | null;
      };
    const apiConversation = async (conversationId: string) =>
      (
        await request(c.server())
          .get(`/conversations/${conversationId}`)
          .set('Authorization', c.auth())
          .expect(200)
      ).body as {
        customer: {
          profilePhoto: { url: string | null; expiresAt: string | null } | null;
        };
      };

    it('Instagram con foto: se guarda la URL y la muestran la Bandeja y Clientes', async () => {
      const igsid = id();
      const expires = new Date(Date.now() + 5 * 24 * HOUR);
      const url = photo('scontent-lim1-1.cdninstagram.com', expires);
      replies.set(igsid, {
        status: 200,
        body: { id: igsid, profile_pic: url },
      });
      const conversation = await write('INSTAGRAM', igsid);
      await service().runOnce();
      expect(calls).toEqual([igsid]);
      expect(await row(conversation.customerId)).toMatchObject({
        status: 'AVAILABLE',
        url,
        channel: 'INSTAGRAM',
        externalContactId: igsid,
        attempts: 0,
      });
      const expected = {
        url,
        expiresAt: new Date(
          Math.floor(expires.getTime() / 1000) * 1000,
        ).toISOString(),
      };
      // Only url and expiresAt leave the backend: no status, error or token.
      expect((await apiCustomer(conversation.customerId)).profilePhoto).toEqual(
        expected,
      );
      expect(
        (await apiConversation(conversation.id)).customer.profilePhoto,
      ).toEqual(expected);
      const list = await request(c.server())
        .get(`/conversations?customerId=${conversation.customerId}`)
        .set('Authorization', c.auth())
        .expect(200);
      const listed = list.body as {
        data: { customer: { profilePhoto: unknown } }[];
      };
      expect(listed.data[0].customer.profilePhoto).toEqual(expected);
    });

    it('Instagram sin foto: NO_PHOTO, avatar con iniciales y sin consultas repetidas', async () => {
      const igsid = id();
      replies.set(igsid, { status: 200, body: { id: igsid } });
      const conversation = await write('INSTAGRAM', igsid);
      await service().runOnce();
      await write('INSTAGRAM', igsid);
      await service().runOnce();
      await service().runOnce(new Date(Date.now() + 6 * 24 * HOUR));
      expect(calls).toEqual([igsid]);
      expect(await row(conversation.customerId)).toMatchObject({
        status: 'NO_PHOTO',
        url: null,
      });
      expect((await apiCustomer(conversation.customerId)).profilePhoto).toEqual(
        {
          url: null,
          expiresAt: null,
        },
      );
      // A week later, and only because the customer is still active, it asks again.
      await service().runOnce(new Date(Date.now() + 8 * 24 * HOUR));
      expect(calls).toEqual([igsid, igsid]);
    });

    it('Messenger con foto y sin foto (con el permiso de perfil concedido)', async () => {
      const [withPhoto, without] = [id(), id()];
      const url = photo(
        'platform-lookaside.fbsbx.com',
        new Date(Date.now() + 2 * 24 * HOUR),
      );
      replies.set(withPhoto, {
        status: 200,
        body: { id: withPhoto, profile_pic: url },
      });
      replies.set(without, { status: 200, body: { id: without } });
      const a = await write('FACEBOOK', withPhoto);
      const b = await write('FACEBOOK', without);
      await service().runOnce();
      expect(calls.sort()).toEqual([withPhoto, without].sort());
      expect(await row(a.customerId)).toMatchObject({
        status: 'AVAILABLE',
        url,
      });
      expect(await row(b.customerId)).toMatchObject({
        status: 'NO_PHOTO',
        url: null,
      });
    });

    it('token sin permisos (100/33, el caso real de Messenger): UNAVAILABLE y una semana sin reintentar', async () => {
      const psid = id();
      replies.set(psid, {
        status: 400,
        body: {
          error: {
            code: 100,
            error_subcode: 33,
            message: 'Unsupported get request. secret-detail',
          },
        },
      });
      const conversation = await write('FACEBOOK', psid);
      await service().runOnce();
      await service().runOnce(new Date(Date.now() + 6 * 24 * HOUR));
      expect(calls).toEqual([psid]);
      const stored = await row(conversation.customerId);
      expect(stored).toMatchObject({
        status: 'UNAVAILABLE',
        errorCode: 'META_100_33',
        url: null,
      });
      // Meta's message is never stored.
      expect(JSON.stringify(stored)).not.toContain('secret-detail');
      expect((await apiCustomer(conversation.customerId)).profilePhoto).toEqual(
        {
          url: null,
          expiresAt: null,
        },
      );
    });

    it('Meta no disponible (503): reintentos espaciados y, tras 5, FAILED por un día', async () => {
      const igsid = id();
      replies.set(igsid, { status: 503 });
      const conversation = await write('INSTAGRAM', igsid);
      let at = Date.now();
      await service().runOnce(new Date(at));
      expect(await row(conversation.customerId)).toMatchObject({
        status: 'PENDING',
        attempts: 1,
        errorCode: 'HTTP_503',
      });
      // Not due again right away: the wait grows 1, 4, 16 and 64 minutes.
      await service().runOnce(new Date(at + 30 * 1000));
      expect(calls).toHaveLength(1);
      for (const minutes of [1, 4, 16, 64]) {
        at += minutes * 60 * 1000 + 1000;
        await service().runOnce(new Date(at));
      }
      expect(calls).toHaveLength(5);
      expect(await row(conversation.customerId)).toMatchObject({
        status: 'FAILED',
        attempts: 0,
      });
      await service().runOnce(new Date(at + 12 * HOUR));
      expect(calls).toHaveLength(5);
    });

    it('429: pausa el canal y no consulta a nadie más en esa pasada', async () => {
      const ids = [id(), id()];
      const limited = { status: 429, headers: { 'retry-after': '600' } };
      for (const value of ids) replies.set(value, limited);
      const customers = [
        await write('INSTAGRAM', ids[0]),
        await write('INSTAGRAM', ids[1]),
      ];
      const at = Date.now();
      // Whichever is asked first gets the 429, and the other one waits.
      await service().runOnce(new Date(at));
      expect(calls).toHaveLength(1);
      // Still paused five minutes later.
      await service().runOnce(new Date(at + 5 * 60 * 1000));
      expect(calls).toHaveLength(1);
      // After Retry-After, both are asked again, and Meta answers.
      for (const value of ids)
        replies.set(value, { status: 200, body: { id: value } });
      await service().runOnce(new Date(at + 11 * 60 * 1000));
      expect([...calls].sort()).toEqual([calls[0], ...ids].sort());
      for (const { customerId } of customers)
        expect(await row(customerId)).toMatchObject({ status: 'NO_PHOTO' });
    });

    it('URL caducada: se borra al vencer, la API no la devuelve y se renueva si el cliente sigue activo', async () => {
      const igsid = id();
      const start = Date.now();
      const first = photo('a.cdninstagram.com', new Date(start + 2 * HOUR));
      const second = photo(
        'b.cdninstagram.com',
        new Date(start + 5 * 24 * HOUR),
      );
      const answers: Reply[] = [
        { status: 200, body: { id: igsid, profile_pic: first } },
        { status: 503 },
        { status: 200, body: { id: igsid, profile_pic: second } },
      ];
      replies.set(igsid, () => answers.shift()!);
      const conversation = await write('INSTAGRAM', igsid);
      await service().runOnce(new Date(start));
      expect((await row(conversation.customerId))?.url).toBe(first);
      // Past its expiry: cleared before anything else, and the refresh fails once.
      await service().runOnce(new Date(start + 3 * HOUR));
      expect(await row(conversation.customerId)).toMatchObject({
        status: 'EXPIRED',
        url: null,
      });
      expect(
        (await apiCustomer(conversation.customerId)).profilePhoto?.url,
      ).toBeNull();
      await service().runOnce(new Date(start + 3 * HOUR + 2 * 60 * 1000));
      expect(await row(conversation.customerId)).toMatchObject({
        status: 'AVAILABLE',
        url: second,
      });
      expect(calls).toEqual([igsid, igsid, igsid]);
    });

    it('mensajes y pasadas simultáneas: un registro y una sola consulta por identidad', async () => {
      const igsid = id();
      replies.set(igsid, () => ({
        status: 200,
        body: {
          id: igsid,
          profile_pic: photo(
            'c.cdninstagram.com',
            new Date(Date.now() + 3 * 24 * HOUR),
          ),
        },
      }));
      const conversations = await Promise.all([
        write('INSTAGRAM', igsid),
        write('INSTAGRAM', igsid),
        write('INSTAGRAM', igsid),
      ]);
      expect(new Set(conversations.map((x) => x.customerId)).size).toBe(1);
      await Promise.all([
        service().runOnce(),
        service().runOnce(),
        service().runOnce(),
      ]);
      expect(calls).toEqual([igsid]);
      expect(
        await db().contactProfilePhoto.count({
          where: { externalContactId: igsid },
        }),
      ).toBe(1);
    });

    it('cada identidad tiene su foto, y una identidad cambiada no hereda la anterior', async () => {
      const [ig, fb] = [id(), id()];
      const igUrl = photo(
        'd.cdninstagram.com',
        new Date(Date.now() + 3 * 24 * HOUR),
      );
      const fbUrl = photo('e.fbcdn.net', new Date(Date.now() + 3 * 24 * HOUR));
      replies.set(ig, { status: 200, body: { id: ig, profile_pic: igUrl } });
      replies.set(fb, { status: 200, body: { id: fb, profile_pic: fbUrl } });
      const a = await write('INSTAGRAM', ig);
      const b = await write('FACEBOOK', fb);
      await service().runOnce();
      expect((await row(a.customerId))?.url).toBe(igUrl);
      expect((await row(b.customerId))?.url).toBe(fbUrl);
      // Meta answering for another user is never stored as this one's photo.
      const mismatch = id();
      replies.set(mismatch, {
        status: 200,
        body: { id: id(), profile_pic: igUrl },
      });
      const m = await write('INSTAGRAM', mismatch);
      await service().runOnce();
      expect(await row(m.customerId)).toMatchObject({
        url: null,
        errorCode: 'ID_MISMATCH',
      });
      // A row whose identity no longer matches its customer is dropped without asking Meta.
      await db().contactProfilePhoto.update({
        where: { customerId: a.customerId },
        data: { externalContactId: id(), nextSyncAt: new Date(0) },
      });
      calls.length = 0;
      await service().runOnce();
      expect(calls).toEqual([]);
      expect(await row(a.customerId)).toBeNull();
    });

    it('WhatsApp: nunca se consulta y la API devuelve profilePhoto null (iniciales)', async () => {
      const conversation = await write(
        'WHATSAPP',
        `+519${randomInt(10000000, 99999999)}`,
      );
      await service().runOnce();
      expect(calls).toEqual([]);
      expect(await row(conversation.customerId)).toBeNull();
      expect(
        (await apiConversation(conversation.id)).customer.profilePhoto,
      ).toBeNull();
      expect(
        (await apiCustomer(conversation.customerId)).profilePhoto,
      ).toBeNull();
    });

    it('apagado o con un canal fuera de la lista: no consulta a Meta', async () => {
      const [ig, fb] = [id(), id()];
      await write('INSTAGRAM', ig);
      await write('FACEBOOK', fb);
      jest.replaceProperty(c.app().get(ContactPhotosConfig), 'channels', [
        'INSTAGRAM',
      ]);
      await service().runOnce();
      expect(calls).toEqual([ig]);
      jest.replaceProperty(c.app().get(ContactPhotosConfig), 'enabled', false);
      await expect(
        service().runOnce(new Date(Date.now() + 30 * 24 * HOUR)),
      ).resolves.toBe(0);
      expect(calls).toEqual([ig]);
    });
  });
}
