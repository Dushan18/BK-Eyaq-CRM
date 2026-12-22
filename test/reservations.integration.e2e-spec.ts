import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Client } from 'pg';
import { createPgAdapter } from '../src/database/pg-adapter';
import { Test } from '@nestjs/testing';
import { type INestApplication, ValidationPipe } from '@nestjs/common';
import * as bcrypt from 'bcrypt';
import request from 'supertest';
import type { App } from 'supertest/types';
import { PrismaClient } from '../generated/prisma/client';
import { RoleCode } from '../generated/prisma/enums';
import { PrismaService } from '../src/database/prisma.service';
import { AppModule } from '../src/app.module';
import {
  closureMail,
  registerSprint2ClosureTests,
} from './sprint2-closure.cases';
import { MailService } from '../src/auth/mail/mail.service';
import { registerMessagingCoreTests } from './messaging-core.cases';
import { registerWhatsAppTests, whatsappTestConfig } from './whatsapp.cases';
import { WhatsAppConfig } from '../src/whatsapp/whatsapp.config';
import { MessengerConfig } from '../src/messenger/messenger.config';
import { InstagramConfig } from '../src/instagram/instagram.config';
import { instagramTestConfig, registerInstagramTests } from './instagram.cases';
import { registerMessengerTests, messengerTestConfig } from './messenger.cases';
import { SamantaConfig } from '../src/samanta/samanta.config';
import { SamantaProvider } from '../src/samanta/samanta.provider';
import {
  registerSamantaTests,
  samantaTestConfig,
  samantaTestProvider,
} from './samanta.cases';
import { EmailConfig } from '../src/email/email.config';
import { MailboxReader } from '../src/email/mailbox-reader';
import {
  emailTestConfig,
  emailTestReader,
  registerEmailTests,
} from './email.cases';
import { registerOwnerApprovalTests } from './owner-approval.cases';
import { registerSamantaMenuTests } from './samanta-menu.cases';
import { registerContactPhotoTests } from './contact-photos.cases';
import {
  mediaTestConfig,
  registerCatalogPhotoTests,
} from './catalog-photos.cases';
import { MediaConfig } from '../src/media/media.config';
import { registerHandoffNoticeTests } from './handoff-notice.cases';

interface BookingResponse {
  assignedUserId?: string | null;
  assignedUser?: { id: string; isActive: boolean; isEligible: boolean } | null;
  noteHistory?: {
    id: string;
    authorUserId: string;
    content: string;
    createdAt: string;
  }[];
  rescheduleHistory?: {
    id: string;
    previousReservationAt: string;
    newReservationAt: string;
    reason: string | null;
    changedByUserId: string;
  }[];
  id: string;
  code: string;
  status: string;
  reservationAt: string | null;
  numberOfPeople: number | null;
  quotedPrice?: string | null;
  currency?: string | null;
  comments?: string | null;
  notes?: string | null;
  updatedAt: string;
  commercialItem?: { id: string; isActive: boolean } | null;
}
interface BookingPage {
  data: BookingResponse[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}
interface Tokens {
  accessToken: string;
  refreshToken: string;
}

const integration =
  process.env.RESERVATIONS_INTEGRATION === '1' ? describe : describe.skip;

integration('Reservas: PostgreSQL aislado, JWT y módulos reales', () => {
  jest.setTimeout(60000);
  const databaseName =
    'crm_reservations_test_' + randomUUID().replaceAll('-', '');
  let databaseCreated = false;
  let admin: Client;
  let prisma: PrismaClient;
  let app: INestApplication;
  let server: App;
  let customerId: string;
  let itemId: string;
  let inactiveId: string;
  let draftId: string;
  const tokens = {} as Record<RoleCode, string>;
  const password = 'OnlyForIsolatedTest123!';
  const future = (days = 7) =>
    new Date(Date.now() + days * 86400000).toISOString();
  const reqBody = () => ({ customerId, sourceChannel: 'PHONE' });
  const resBody = () => ({
    customerId,
    reservationAt: future(),
    numberOfPeople: 4,
  });
  const auth = (role: RoleCode = RoleCode.ADMIN) => `Bearer ${tokens[role]}`;
  const createRequest = async (extra: object = {}) => {
    const result = await request(server)
      .post('/reservation-requests')
      .set('Authorization', auth())
      .send({ ...reqBody(), ...extra })
      .expect(201);
    return result.body as BookingResponse;
  };
  const createReservation = async (extra: object = {}) => {
    const result = await request(server)
      .post('/reservations')
      .set('Authorization', auth())
      .send({ ...resBody(), ...extra })
      .expect(201);
    return result.body as BookingResponse;
  };

  beforeAll(async () => {
    // The app reads the developer's .env, whose Redis a running backend also uses: queues
    // of its own keep this run from taking that backend's jobs, and vice versa.
    process.env.MESSAGING_QUEUE_PREFIX = 'crm-test-' + randomUUID();
    const connectionString =
      process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL;
    if (!connectionString)
      throw new Error('Se requiere TEST_DATABASE_URL o DATABASE_URL');
    admin = new Client({ connectionString });
    await admin.connect();
    if (!/^crm_reservations_test_[a-f0-9]{32}$/.test(databaseName))
      throw new Error('Nombre temporal inválido');
    await admin.query('CREATE DATABASE "' + databaseName + '"');
    databaseCreated = true;
    const testUrl = new URL(connectionString);
    testUrl.pathname = '/' + databaseName;
    testUrl.searchParams.delete('schema');
    const migrationClient = new Client({
      connectionString: testUrl.toString(),
    });
    await migrationClient.connect();
    try {
      const migrationRoot = resolve(__dirname, '../prisma/migrations');
      for (const folder of readdirSync(migrationRoot, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .sort((a, b) => a.name.localeCompare(b.name))) {
        await migrationClient.query(
          readFileSync(
            resolve(migrationRoot, folder.name, 'migration.sql'),
            'utf8',
          ),
        );
      }
    } finally {
      await migrationClient.end();
    }
    prisma = new PrismaClient({
      adapter: createPgAdapter(testUrl.toString()),
    });
    await prisma.$connect();
    const fixture = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(PrismaService)
      .useValue(prisma)
      .overrideProvider(MailService)
      .useValue(closureMail)
      .overrideProvider(WhatsAppConfig)
      .useValue(whatsappTestConfig)
      .overrideProvider(MessengerConfig)
      .useValue(messengerTestConfig)
      .overrideProvider(InstagramConfig)
      .useValue(instagramTestConfig)
      .overrideProvider(SamantaConfig)
      .useValue(samantaTestConfig)
      .overrideProvider(SamantaProvider)
      .useValue(samantaTestProvider)
      .overrideProvider(EmailConfig)
      .useValue(emailTestConfig)
      .overrideProvider(MediaConfig)
      .useValue(mediaTestConfig)
      .overrideProvider(MailboxReader)
      .useValue(emailTestReader)
      .compile();
    app = fixture.createNestApplication({ rawBody: true });
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    await app.init();
    server = app.getHttpServer() as App;
    await prisma.restaurantConfig.create({
      data: {
        businessName: 'Test restaurant',
        address: 'Test address',
        whatsappNumber: '+51987654321',
        email: 'restaurant@example.com',
        currency: 'PEN',
        timeZone: 'America/Lima',
        reservationPolicy: 'Test policy',
        cancellationPolicy: 'Test cancellation',
        responseTimeoutMinutes: 15,
      },
    });
    const passwordHash = await bcrypt.hash(password, 4);
    for (const role of Object.values(RoleCode)) {
      const createdRole = await prisma.role.create({
        data: { code: role, name: role },
      });
      await prisma.user.create({
        data: {
          firstName: role,
          lastName: 'Test',
          email: `${role.toLowerCase()}@test.example`,
          passwordHash,
          roles: { create: { roleId: createdRole.id } },
        },
      });
      const login = await request(server)
        .post('/auth/login')
        .send({ email: `${role.toLowerCase()}@test.example`, password })
        .expect(201);
      tokens[role] = (login.body as Tokens).accessToken;
    }
    const customer = await prisma.customer.create({
      data: {
        firstName: 'ReservaTest',
        email: 'customer@example.com',
        normalizedEmail: 'customer@example.com',
        sourceChannel: 'PHONE',
        phone: '+51 987 654 321',
        normalizedPhone: '+51987654321',
      },
    });
    customerId = customer.id;
    const category = await prisma.commercialCategory.create({
      data: { nameEs: 'Test category', normalizedNameEs: 'test category' },
    });
    for (const [name, active, approved] of [
      ['active', true, true],
      ['inactive', false, true],
      ['draft', true, false],
    ] as const) {
      const item = await prisma.commercialItem.create({
        data: {
          nameEs: name,
          normalizedName: name,
          categoryId: category.id,
          type: 'SERVICE',
          isActive: active,
          approvalStatus: approved ? 'APPROVED' : 'DRAFT',
        },
      });
      if (name === 'active') itemId = item.id;
      if (name === 'inactive') inactiveId = item.id;
      if (name === 'draft') draftId = item.id;
    }
  });

  afterAll(async () => {
    try {
      if (app) await app.close();
    } finally {
      if (prisma) await prisma.$disconnect();
      if (admin) {
        try {
          if (
            databaseCreated &&
            /^crm_reservations_test_[a-f0-9]{32}$/.test(databaseName)
          )
            await admin.query('DROP DATABASE "' + databaseName + '"');
        } finally {
          await admin.end();
        }
      }
    }
  });

  it.each([RoleCode.ADMIN, RoleCode.OPERATOR])(
    '%s crea solicitud incompleta con JWT real',
    async (role) => {
      const result = await request(server)
        .post('/reservation-requests')
        .set('Authorization', auth(role))
        .send(reqBody())
        .expect(201);
      expect((result.body as BookingResponse).status).toBe('INCOMPLETE_DATA');
    },
  );

  it.each([RoleCode.OWNER, RoleCode.SUPPORT])(
    '%s no escribe solicitudes',
    async (role) => {
      const id = randomUUID();
      await request(server)
        .post('/reservation-requests')
        .set('Authorization', auth(role))
        .send(reqBody())
        .expect(403);
      await request(server)
        .patch(`/reservation-requests/${id}`)
        .set('Authorization', auth(role))
        .send({ comments: 'Test' })
        .expect(403);
      await request(server)
        .patch(`/reservation-requests/${id}/status`)
        .set('Authorization', auth(role))
        .send({ status: 'CANCELLED' })
        .expect(403);
    },
  );

  it.each([RoleCode.OPERATOR, RoleCode.OWNER, RoleCode.SUPPORT])(
    '%s no crea reserva manual',
    async (role) => {
      await request(server)
        .post('/reservations')
        .set('Authorization', auth(role))
        .send(resBody())
        .expect(403);
    },
  );

  it.each([RoleCode.ADMIN, RoleCode.OWNER, RoleCode.OPERATOR])(
    '%s consulta listas y detalles',
    async (role) => {
      const rr = await createRequest();
      const r = await createReservation();
      for (const path of [
        '/reservation-requests',
        `/reservation-requests/${rr.id}`,
        '/reservations',
        `/reservations/${r.id}`,
      ])
        await request(server)
          .get(path)
          .set('Authorization', auth(role))
          .expect(200);
    },
  );

  it('SUPPORT no lee, OWNER/SUPPORT no actualizan reservas', async () => {
    const r = await createReservation();
    for (const path of [
      '/reservation-requests',
      '/reservations',
      `/reservations/${r.id}`,
    ])
      await request(server)
        .get(path)
        .set('Authorization', auth(RoleCode.SUPPORT))
        .expect(403);
    for (const role of [RoleCode.OWNER, RoleCode.SUPPORT]) {
      await request(server)
        .patch(`/reservations/${r.id}`)
        .set('Authorization', auth(role))
        .send({ notes: 'Test' })
        .expect(403);
      await request(server)
        .patch(`/reservations/${r.id}/status`)
        .set('Authorization', auth(role))
        .send({ status: 'CANCELLED' })
        .expect(403);
    }
  });

  it('sin token o token inválido devuelve 401', async () => {
    for (const path of ['/reservation-requests', '/reservations']) {
      await request(server).get(path).expect(401);
      await request(server).post(path).send({}).expect(401);
      await request(server)
        .get(path)
        .set('Authorization', 'Bearer invalid')
        .expect(401);
    }
  });

  it('cliente inexistente devuelve 404 en ambos módulos', async () => {
    await request(server)
      .post('/reservation-requests')
      .set('Authorization', auth())
      .send({ ...reqBody(), customerId: randomUUID() })
      .expect(404);
    await request(server)
      .post('/reservations')
      .set('Authorization', auth())
      .send({ ...resBody(), customerId: randomUUID() })
      .expect(404);
  });

  it('item inexistente 404, inactivo/borrador 400', async () => {
    for (const [commercialItemId, expected] of [
      [randomUUID(), 404],
      [inactiveId, 400],
      [draftId, 400],
    ] as const) {
      await request(server)
        .post('/reservation-requests')
        .set('Authorization', auth())
        .send({ ...reqBody(), commercialItemId })
        .expect(expected);
      await request(server)
        .post('/reservations')
        .set('Authorization', auth())
        .send({ ...resBody(), commercialItemId })
        .expect(expected);
    }
  });

  it.each([
    { numberOfPeople: 0 },
    { numberOfPeople: 1.5 },
    { reservationAt: 'bad' },
    { reservationAt: '2030-01-01T12:00:00' },
    { reservationAt: '2000-01-01T12:00:00Z' },
    { quotedPrice: '-1.00' },
    { quotedPrice: '1.234' },
    { status: 'ACCEPTED' },
  ])('rechaza solicitud inválida %j', async (bad) => {
    await request(server)
      .post('/reservation-requests')
      .set('Authorization', auth())
      .send({ ...reqBody(), ...bad })
      .expect(400);
  });

  it('completa y vuelve a incompleta sin alterar Customer', async () => {
    const before = await prisma.customer.findUniqueOrThrow({
      where: { id: customerId },
    });
    const rr = await createRequest();
    const complete = await request(server)
      .patch(`/reservation-requests/${rr.id}`)
      .set('Authorization', auth(RoleCode.OPERATOR))
      .send({ reservationAt: future(), numberOfPeople: 4 })
      .expect(200);
    expect((complete.body as BookingResponse).status).toBe('READY_TO_SEND');
    const incomplete = await request(server)
      .patch(`/reservation-requests/${rr.id}`)
      .set('Authorization', auth())
      .send({ numberOfPeople: null })
      .expect(200);
    expect((incomplete.body as BookingResponse).status).toBe('INCOMPLETE_DATA');
    expect(
      await prisma.customer.findUniqueOrThrow({ where: { id: customerId } }),
    ).toEqual(before);
  });

  it('precio string y moneda snapshot, PATCH omisión/null', async () => {
    const rr = await createRequest({
      quotedPrice: '150.00',
      comments: 'Original',
    });
    expect(rr).toMatchObject({ quotedPrice: '150.00', currency: 'PEN' });
    await prisma.restaurantConfig.update({
      where: { scope: 'GLOBAL' },
      data: { currency: 'USD' },
    });
    try {
      const patched = await request(server)
        .patch(`/reservation-requests/${rr.id}`)
        .set('Authorization', auth())
        .send({ specialRequirements: 'Test' })
        .expect(200);
      expect(patched.body as BookingResponse).toMatchObject({
        quotedPrice: '150.00',
        currency: 'PEN',
        comments: 'Original',
      });
      await request(server)
        .patch(`/reservation-requests/${rr.id}`)
        .set('Authorization', auth())
        .send({ currency: null })
        .expect(400);
      const cleared = await request(server)
        .patch(`/reservation-requests/${rr.id}`)
        .set('Authorization', auth())
        .send({ quotedPrice: null, comments: null })
        .expect(200);
      expect(cleared.body as BookingResponse).toMatchObject({
        quotedPrice: null,
        currency: null,
        comments: null,
      });
    } finally {
      await prisma.restaurantConfig.update({
        where: { scope: 'GLOBAL' },
        data: { currency: 'PEN' },
      });
    }
    await request(server)
      .post('/reservation-requests')
      .set('Authorization', auth())
      .send({ ...reqBody(), currency: 'USD' })
      .expect(400);
  });

  it('cancela idempotentemente y no reactiva mediante PATCH', async () => {
    const rr = await createRequest();
    const path = `/reservation-requests/${rr.id}`;
    const cancelled = await request(server)
      .patch(`${path}/status`)
      .set('Authorization', auth())
      .send({ status: 'CANCELLED' })
      .expect(200);
    const repeated = await request(server)
      .patch(`${path}/status`)
      .set('Authorization', auth())
      .send({ status: 'CANCELLED' })
      .expect(200);
    expect((repeated.body as BookingResponse).updatedAt).toBe(
      (cancelled.body as BookingResponse).updatedAt,
    );
    await request(server)
      .patch(path)
      .set('Authorization', auth())
      .send({ reservationAt: future(), numberOfPeople: 2 })
      .expect(409);
  });

  it.each(['ACCEPTED', 'REJECTED', 'READY_TO_SEND', 'RENEGOTIATING'])(
    'no permite asignar manualmente %s',
    async (status) => {
      const rr = await createRequest();
      await request(server)
        .patch(`/reservation-requests/${rr.id}/status`)
        .set('Authorization', auth())
        .send({ status })
        .expect(400);
    },
  );

  it('creaciones concurrentes generan códigos únicos', async () => {
    const requests = await Promise.all(
      Array.from({ length: 8 }, () => createRequest()),
    );
    const reservations = await Promise.all(
      Array.from({ length: 8 }, () => createReservation()),
    );
    expect(new Set(requests.map((row) => row.code)).size).toBe(8);
    expect(new Set(reservations.map((row) => row.code)).size).toBe(8);
    for (const row of requests) expect(row.code).toMatch(/^RES-\d{4}-\d{6,}$/);
    for (const row of reservations)
      expect(row.code).toMatch(/^R-\d{4}-\d{6,}$/);
  });

  it('cancelación concurrente no se pierde frente a edición', async () => {
    const rr = await createRequest();
    const results = await Promise.all([
      request(server)
        .patch(`/reservation-requests/${rr.id}/status`)
        .set('Authorization', auth())
        .send({ status: 'CANCELLED' }),
      request(server)
        .patch(`/reservation-requests/${rr.id}`)
        .set('Authorization', auth())
        .send({ numberOfPeople: 3, reservationAt: future() }),
    ]);
    expect(results[0].status).toBe(200);
    expect([200, 409]).toContain(results[1].status);
    expect(
      (
        await prisma.reservationRequest.findUniqueOrThrow({
          where: { id: rr.id },
        })
      ).status,
    ).toBe('CANCELLED');
  });

  it('M8: conversación vinculada e historial de cambios de estado', async () => {
    const admin = await prisma.user.findUniqueOrThrow({
      where: { email: 'admin@test.example' },
      select: { id: true },
    });
    const [owner, other] = await Promise.all(
      ['+51900000801', '+51900000802'].map((phone) =>
        prisma.customer.create({
          data: {
            firstName: 'M8',
            phone,
            normalizedPhone: phone,
            sourceChannel: 'WHATSAPP',
          },
        }),
      ),
    );
    const conversation = await prisma.conversation.create({
      data: { customerId: owner.id, channel: 'WHATSAPP' },
    });
    const foreign = await prisma.conversation.create({
      data: { customerId: other.id, channel: 'WHATSAPP' },
    });
    const rr = await createRequest({
      customerId: owner.id,
      sourceChannel: 'WHATSAPP',
      conversationId: conversation.id,
    });
    expect(rr).toMatchObject({
      conversationId: conversation.id,
      status: 'INCOMPLETE_DATA',
    });
    await request(server)
      .post('/reservation-requests')
      .set('Authorization', auth())
      .send({
        customerId: owner.id,
        sourceChannel: 'WHATSAPP',
        conversationId: foreign.id,
      })
      .expect(400);
    await request(server)
      .patch(`/reservation-requests/${rr.id}`)
      .set('Authorization', auth())
      .send({ reservationAt: future(9), numberOfPeople: 2 })
      .expect(200);
    // Same status: no new row.
    await request(server)
      .patch(`/reservation-requests/${rr.id}`)
      .set('Authorization', auth())
      .send({ comments: 'Ventana' })
      .expect(200);
    // A retried cancel (two at once) records one change.
    const cancels = await Promise.all(
      [1, 2].map(() =>
        request(server)
          .patch(`/reservation-requests/${rr.id}/status`)
          .set('Authorization', auth())
          .send({ status: 'CANCELLED', reason: ' Cliente desistió ' }),
      ),
    );
    expect(cancels.map((result) => result.status)).toEqual([200, 200]);
    const detail = await request(server)
      .get(`/reservation-requests/${rr.id}`)
      .set('Authorization', auth(RoleCode.OWNER))
      .expect(200);
    const history = (
      detail.body as {
        statusHistory: {
          previousStatus: string;
          newStatus: string;
          actorType: string;
          actorId: string | null;
          reason: string | null;
          actor: { id: string; firstName: string } | null;
        }[];
      }
    ).statusHistory;
    expect(history).toEqual([
      expect.objectContaining({
        previousStatus: 'INCOMPLETE_DATA',
        newStatus: 'READY_TO_SEND',
        actorType: 'USER',
        actorId: admin.id,
        reason: null,
        actor: expect.objectContaining({ id: admin.id }) as unknown,
      }),
      expect.objectContaining({
        previousStatus: 'READY_TO_SEND',
        newStatus: 'CANCELLED',
        actorType: 'USER',
        reason: 'Cliente desistió',
      }),
    ]);
    const listed = await request(server)
      .get('/reservation-requests')
      .query({ conversationId: conversation.id })
      .set('Authorization', auth())
      .expect(200);
    expect((listed.body as BookingPage).data.map((row) => row.id)).toEqual([
      rr.id,
    ]);
    // The database itself refuses a non-change and an unidentified user.
    for (const data of [
      {
        previousStatus: 'CANCELLED',
        newStatus: 'CANCELLED',
        actorType: 'SYSTEM',
      },
      {
        previousStatus: 'READY_TO_SEND',
        newStatus: 'CANCELLED',
        actorType: 'USER',
      },
    ] as const)
      await expect(
        prisma.reservationRequestStatusHistory.create({
          data: { reservationRequestId: rr.id, ...data },
        }),
      ).rejects.toThrow();
  });

  describe('aprobación manual de solicitudes (OWNER y ADMIN)', () => {
    interface Approval {
      request: BookingResponse;
      reservation: BookingResponse & {
        reservationRequestId: string;
        customerId: string;
      };
    }
    const ready = () =>
      createRequest({
        reservationAt: future(5),
        numberOfPeople: 3,
        commercialItemId: itemId,
        specialRequirements: 'Silla para bebé',
      });
    const approve = (id: string, role: RoleCode = RoleCode.OWNER) =>
      request(server)
        .post(`/reservation-requests/${id}/approve`)
        .set('Authorization', auth(role));
    const reject = (
      id: string,
      body: object = {},
      role: RoleCode = RoleCode.OWNER,
    ) =>
      request(server)
        .post(`/reservation-requests/${id}/reject`)
        .set('Authorization', auth(role))
        .send(body);
    const reservationsOf = (id: string) =>
      prisma.reservation.findMany({ where: { reservationRequestId: id } });
    const history = (id: string) =>
      prisma.reservationRequestStatusHistory.findMany({
        where: { reservationRequestId: id },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      });

    it('el dueño aprueba: ACCEPTED, historial USER y una reserva CONFIRMED en el calendario', async () => {
      const rr = await ready();
      const owner = await prisma.user.findUniqueOrThrow({
        where: { email: 'owner@test.example' },
        select: { id: true },
      });
      // Before approval, the request is not in the calendar.
      expect(await reservationsOf(rr.id)).toHaveLength(0);
      const result = await approve(rr.id).expect(200);
      const body = result.body as Approval;
      expect(body.request).toMatchObject({ id: rr.id, status: 'ACCEPTED' });
      expect(body.reservation).toMatchObject({
        reservationRequestId: rr.id,
        customerId,
        status: 'CONFIRMED',
        numberOfPeople: 3,
        reservationAt: rr.reservationAt,
        notes: 'Silla para bebé',
        commercialItem: expect.objectContaining({ id: itemId }) as unknown,
      });
      expect(body.reservation.code).toMatch(/^R-\d{4}-\d{6,}$/);
      await request(server)
        .get(`/reservations/${body.reservation.id}`)
        .set('Authorization', auth(RoleCode.OPERATOR))
        .expect(200);
      expect(await history(rr.id)).toEqual([
        expect.objectContaining({
          previousStatus: 'READY_TO_SEND',
          newStatus: 'ACCEPTED',
          actorType: 'USER',
          actorId: owner.id,
        }),
      ]);
      const detail = await request(server)
        .get(`/reservation-requests/${rr.id}`)
        .set('Authorization', auth(RoleCode.OPERATOR))
        .expect(200);
      expect(
        (detail.body as { reservation: { id: string; status: string } })
          .reservation,
      ).toMatchObject({ id: body.reservation.id, status: 'CONFIRMED' });
    });

    it('aprobar otra vez devuelve la misma reserva y no duplica nada', async () => {
      const rr = await ready();
      const first = (await approve(rr.id).expect(200)).body as Approval;
      const again = (await approve(rr.id, RoleCode.ADMIN).expect(200))
        .body as Approval;
      expect(again.reservation.id).toBe(first.reservation.id);
      expect(await reservationsOf(rr.id)).toHaveLength(1);
      expect(await history(rr.id)).toHaveLength(1);
    });

    it('aprobaciones concurrentes crean una sola reserva', async () => {
      const rr = await ready();
      const results = await Promise.all([
        approve(rr.id),
        approve(rr.id, RoleCode.ADMIN),
        approve(rr.id),
      ]);
      for (const result of results) expect([200, 409]).toContain(result.status);
      const ok = results.filter((result) => result.status === 200);
      expect(ok.length).toBeGreaterThan(0);
      const reservations = await reservationsOf(rr.id);
      expect(reservations).toHaveLength(1);
      for (const result of ok)
        expect((result.body as Approval).reservation.id).toBe(
          reservations[0].id,
        );
      expect(
        (await history(rr.id)).filter((row) => row.newStatus === 'ACCEPTED'),
      ).toHaveLength(1);
    });

    it.each([RoleCode.OPERATOR, RoleCode.SUPPORT])(
      '%s no puede aprobar ni rechazar',
      async (role) => {
        const rr = await ready();
        await approve(rr.id, role).expect(403);
        await reject(rr.id, {}, role).expect(403);
        expect(
          (
            await prisma.reservationRequest.findUniqueOrThrow({
              where: { id: rr.id },
            })
          ).status,
        ).toBe('READY_TO_SEND');
        expect(await reservationsOf(rr.id)).toHaveLength(0);
      },
    );

    it('rechazar: REJECTED con motivo, sin reserva; repetir no cambia nada; ya no se puede aprobar', async () => {
      const rr = await ready();
      const result = await reject(rr.id, {
        reason: '  No hay mesas ese día  ',
      }).expect(200);
      expect(result.body).toMatchObject({ id: rr.id, status: 'REJECTED' });
      expect(await reservationsOf(rr.id)).toHaveLength(0);
      await reject(rr.id, { reason: 'Otro motivo' }, RoleCode.ADMIN).expect(
        200,
      );
      expect(await history(rr.id)).toEqual([
        expect.objectContaining({
          previousStatus: 'READY_TO_SEND',
          newStatus: 'REJECTED',
          reason: 'No hay mesas ese día',
        }),
      ]);
      const blocked = await approve(rr.id).expect(409);
      expect((blocked.body as { message: string }).message).toBe(
        'La solicitud no se puede aprobar en su estado actual',
      );
      expect(await reservationsOf(rr.id)).toHaveLength(0);
    });

    it('una aprobada no se rechaza ni se cancela como solicitud', async () => {
      const rr = await ready();
      await approve(rr.id).expect(200);
      const blocked = await reject(rr.id).expect(409);
      expect((blocked.body as { message: string }).message).toBe(
        'La solicitud ya fue aprobada: cancela su reserva desde el calendario',
      );
      await request(server)
        .patch(`/reservation-requests/${rr.id}/status`)
        .set('Authorization', auth())
        .send({ status: 'CANCELLED' })
        .expect(409);
    });

    it('una solicitud incompleta no se aprueba, pero sí se puede rechazar', async () => {
      const rr = await createRequest();
      const blocked = await approve(rr.id).expect(409);
      expect((blocked.body as { message: string }).message).toBe(
        'Completa la fecha y el número de personas antes de aprobar la solicitud',
      );
      await reject(rr.id).expect(200);
    });

    it('validación de la ruta y del body', async () => {
      await approve('no-es-uuid').expect(400);
      await approve(randomUUID()).expect(404);
      const rr = await ready();
      await reject(rr.id, { status: 'REJECTED' }).expect(400);
      await reject(rr.id, { reason: 'x'.repeat(1001) }).expect(400);
    });
  });

  it('filtros combinables y búsqueda de código, nombre y teléfono', async () => {
    const rr = await createRequest({
      commercialItemId: itemId,
      reservationAt: future(20),
      numberOfPeople: 2,
    });
    const result = await request(server)
      .get('/reservation-requests')
      .set('Authorization', auth())
      .query({
        search: rr.code,
        status: 'READY_TO_SEND',
        customerId,
        commercialItemId: itemId,
        channel: 'PHONE',
        dateFrom: future(19),
        dateTo: future(21),
        page: 1,
        limit: 1,
      })
      .expect(200);
    expect((result.body as BookingPage).data.map((row) => row.id)).toEqual([
      rr.id,
    ]);
    expect((result.body as BookingPage).pagination).toEqual({
      page: 1,
      limit: 1,
      total: 1,
      totalPages: 1,
    });
    for (const search of ['ReservaTest', '987654321']) {
      const found = await request(server)
        .get('/reservation-requests')
        .set('Authorization', auth())
        .query({ search, commercialItemId: itemId, limit: 100 })
        .expect(200);
      expect(
        (found.body as BookingPage).data.some((row) => row.id === rr.id),
      ).toBe(true);
    }
    const otherChannel = await request(server)
      .get('/reservation-requests')
      .set('Authorization', auth())
      .query({ search: rr.code, channel: 'EMAIL' })
      .expect(200);
    expect((otherChannel.body as BookingPage).pagination.total).toBe(0);
  });

  it('historial conserva item desactivado y permite editar notas', async () => {
    const rr = await createRequest({
      commercialItemId: itemId,
      reservationAt: future(),
      numberOfPeople: 2,
    });
    const r = await createReservation({ commercialItemId: itemId });
    await prisma.commercialItem.update({
      where: { id: itemId },
      data: { isActive: false },
    });
    try {
      for (const [path, body] of [
        [
          `/reservation-requests/${rr.id}`,
          { comments: 'histórico', commercialItemId: itemId },
        ],
        [
          `/reservations/${r.id}`,
          { notes: 'histórico', commercialItemId: itemId },
        ],
      ] as const) {
        const updated = await request(server)
          .patch(path)
          .set('Authorization', auth())
          .send(body)
          .expect(200);
        expect((updated.body as BookingResponse).commercialItem).toMatchObject({
          id: itemId,
          isActive: false,
        });
      }
    } finally {
      await prisma.commercialItem.update({
        where: { id: itemId },
        data: { isActive: true },
      });
    }
  });

  it('reserva manual confirmada no acepta vínculo ni estado ni fechas pasadas', async () => {
    const r = await createReservation();
    expect(r.status).toBe('CONFIRMED');
    for (const bad of [
      { reservationRequestId: randomUUID() },
      { status: 'COMPLETED' },
      { reservationAt: '2000-01-01T12:00:00Z' },
      { numberOfPeople: null },
    ]) {
      await request(server)
        .post('/reservations')
        .set('Authorization', auth())
        .send({ ...resBody(), ...bad })
        .expect(400);
    }
  });

  it('OPERATOR reprograma, conserva código y cancela', async () => {
    const r = await createReservation();
    const updated = await request(server)
      .patch(`/reservations/${r.id}`)
      .set('Authorization', auth(RoleCode.OPERATOR))
      .send({ reservationAt: future(10), numberOfPeople: 6, notes: 'Cambio' })
      .expect(200);
    expect(updated.body as BookingResponse).toMatchObject({
      code: r.code,
      numberOfPeople: 6,
      status: 'RESCHEDULED',
    });
    await request(server)
      .patch(`/reservations/${r.id}/status`)
      .set('Authorization', auth(RoleCode.OPERATOR))
      .send({ status: 'CANCELLED' })
      .expect(200);
    await request(server)
      .patch(`/reservations/${r.id}`)
      .set('Authorization', auth())
      .send({ notes: 'No permitido' })
      .expect(409);
    await request(server)
      .patch(`/reservations/${r.id}/status`)
      .set('Authorization', auth())
      .send({ status: 'CONFIRMED' })
      .expect(409);
  });

  it('flujo operativo y no-show respetan hora reservada', async () => {
    const r = await createReservation();
    for (const status of ['IN_SERVICE', 'NO_SHOW', 'COMPLETED'])
      await request(server)
        .patch(`/reservations/${r.id}/status`)
        .set('Authorization', auth())
        .send({ status })
        .expect(409);
    // Fixture histórica: la API manual no permite importar reservas pasadas.
    await prisma.reservation.update({
      where: { id: r.id },
      data: { reservationAt: new Date(Date.now() - 60000) },
    });
    await request(server)
      .patch(`/reservations/${r.id}`)
      .set('Authorization', auth())
      .send({ notes: 'Nota histórica' })
      .expect(200);
    await request(server)
      .patch(`/reservations/${r.id}/status`)
      .set('Authorization', auth(RoleCode.OPERATOR))
      .send({ status: 'IN_SERVICE' })
      .expect(200);
    await request(server)
      .patch(`/reservations/${r.id}/status`)
      .set('Authorization', auth(RoleCode.OPERATOR))
      .send({ status: 'COMPLETED' })
      .expect(200);
    const absent = await createReservation();
    await prisma.reservation.update({
      where: { id: absent.id },
      data: { reservationAt: new Date(Date.now() - 60000) },
    });
    await request(server)
      .patch(`/reservations/${absent.id}/status`)
      .set('Authorization', auth())
      .send({ status: 'NO_SHOW' })
      .expect(200);
  });

  it('calendario excluye solicitudes, rango semiabierto y orden cronológico', async () => {
    const start = new Date(Date.now() + 60 * 86400000);
    start.setUTCHours(0, 0, 0, 0);
    const middle = new Date(start.getTime() + 3600000);
    const end = new Date(start.getTime() + 86400000);
    const ready = await createRequest({
      reservationAt: start.toISOString(),
      numberOfPeople: 2,
    });
    const rejected = await createRequest({
      reservationAt: start.toISOString(),
      numberOfPeople: 2,
    });
    const cancelled = await createRequest({
      reservationAt: start.toISOString(),
      numberOfPeople: 2,
    });
    await request(server)
      .patch(`/reservation-requests/${cancelled.id}/status`)
      .set('Authorization', auth())
      .send({ status: 'CANCELLED' })
      .expect(200);
    await prisma.reservationRequest.update({
      where: { id: rejected.id },
      data: { status: 'REJECTED' },
    });
    const later = await createReservation({
      reservationAt: middle.toISOString(),
    });
    const first = await createReservation({
      reservationAt: start.toISOString(),
    });
    await createReservation({ reservationAt: end.toISOString() });
    const result = await request(server)
      .get('/reservations')
      .set('Authorization', auth())
      .query({
        dateFrom: start.toISOString(),
        dateTo: end.toISOString(),
        status: 'CONFIRMED',
        customerId,
      })
      .expect(200);
    const ids = (result.body as BookingPage).data.map((row) => row.id);
    expect(ids).toEqual([first.id, later.id]);
    expect(ids).not.toContain(ready.id);
    expect(ids).not.toContain(rejected.id);
    expect(ids).not.toContain(cancelled.id);
    const page = await request(server)
      .get('/reservations')
      .set('Authorization', auth())
      .query({
        dateFrom: start.toISOString(),
        dateTo: end.toISOString(),
        limit: 1,
        page: 2,
      })
      .expect(200);
    expect((page.body as BookingPage).data.map((row) => row.id)).toEqual([
      later.id,
    ]);
    expect((page.body as BookingPage).pagination.totalPages).toBe(2);
  });

  it('normaliza offset al mismo instante UTC', async () => {
    const day = future(40).slice(0, 10);
    const r = await createReservation({
      reservationAt: `${day}T12:00:00-05:00`,
    });
    expect(r.reservationAt).toBe(`${day}T17:00:00.000Z`);
  });

  it('rango invertido, UUID inválido, ausencia y PATCH vacío', async () => {
    for (const root of ['/reservation-requests', '/reservations']) {
      await request(server)
        .get(root)
        .set('Authorization', auth())
        .query({ dateFrom: future(10), dateTo: future(1) })
        .expect(400);
      await request(server)
        .get(`${root}/invalid`)
        .set('Authorization', auth())
        .expect(400);
      await request(server)
        .get(`${root}/${randomUUID()}`)
        .set('Authorization', auth())
        .expect(404);
      await request(server)
        .patch(`${root}/${randomUUID()}`)
        .set('Authorization', auth())
        .send({})
        .expect(400);
      await request(server)
        .patch(`${root}/${randomUUID()}`)
        .set('Authorization', auth())
        .send(
          root === '/reservations' ? { notes: 'Test' } : { comments: 'Test' },
        )
        .expect(404);
    }
  });

  it('DB garantiza una sola reserva por solicitud bajo concurrencia', async () => {
    const rr = await createRequest({
      reservationAt: future(),
      numberOfPeople: 2,
    });
    // Fixture futura ACCEPTED, no endpoint de aprobación.
    await prisma.reservationRequest.update({
      where: { id: rr.id },
      data: { status: 'ACCEPTED' },
    });
    const outcomes = await Promise.allSettled(
      [1, 2].map((n) =>
        prisma.reservation.create({
          data: {
            code: `FIXTURE-${n}-${rr.id.slice(0, 24)}`,
            customerId,
            reservationRequestId: rr.id,
            reservationAt: new Date(future()),
            numberOfPeople: 2,
          },
        }),
      ),
    );
    expect(
      outcomes.filter((outcome) => outcome.status === 'fulfilled'),
    ).toHaveLength(1);
    expect(
      await prisma.reservation.count({
        where: { reservationRequestId: rr.id },
      }),
    ).toBe(1);
  });

  it('restricciones SQL impiden datos inválidos y eliminación del historial', async () => {
    const rr = await createRequest();
    await expect(
      prisma.reservationRequest.update({
        where: { id: rr.id },
        data: { status: 'READY_TO_SEND' },
      }),
    ).rejects.toThrow();
    await expect(
      prisma.reservationRequest.update({
        where: { id: rr.id },
        data: { numberOfPeople: 0 },
      }),
    ).rejects.toThrow();
    await expect(
      prisma.reservationRequest.update({
        where: { id: rr.id },
        data: { quotedPrice: '-1', currency: 'PEN' },
      }),
    ).rejects.toThrow();
    await expect(
      prisma.reservationRequest.update({
        where: { id: rr.id },
        data: { currency: 'PEN' },
      }),
    ).rejects.toThrow();
    await expect(
      prisma.customer.delete({ where: { id: customerId } }),
    ).rejects.toThrow();
    await expect(
      prisma.commercialItem.delete({ where: { id: itemId } }),
    ).rejects.toThrow();
  });

  it('sin configuración falla de forma controlada y no crea registros', async () => {
    const config = await prisma.restaurantConfig.findUniqueOrThrow({
      where: { scope: 'GLOBAL' },
    });
    const before = await prisma.reservationRequest.count();
    await prisma.restaurantConfig.delete({ where: { id: config.id } });
    try {
      await request(server)
        .post('/reservation-requests')
        .set('Authorization', auth())
        .send(reqBody())
        .expect(409);
      await request(server)
        .post('/reservations')
        .set('Authorization', auth())
        .send(resBody())
        .expect(409);
      expect(await prisma.reservationRequest.count()).toBe(before);
    } finally {
      await prisma.restaurantConfig.create({ data: config });
    }
  });

  it('PATCH valida relaciones nuevas, conserva omitidos y elimina opcionales', async () => {
    const rr = await createRequest({
      commercialItemId: itemId,
      comments: 'Original',
    });
    const r = await createReservation({
      commercialItemId: itemId,
      notes: 'Original',
    });
    for (const path of [
      `/reservation-requests/${rr.id}`,
      `/reservations/${r.id}`,
    ]) {
      await request(server)
        .patch(path)
        .set('Authorization', auth())
        .send({ customerId: randomUUID() })
        .expect(404);
      await request(server)
        .patch(path)
        .set('Authorization', auth())
        .send({ commercialItemId: randomUUID() })
        .expect(404);
      await request(server)
        .patch(path)
        .set('Authorization', auth())
        .send({ commercialItemId: draftId })
        .expect(400);
      const result = await request(server)
        .patch(path)
        .set('Authorization', auth())
        .send({ commercialItemId: null })
        .expect(200);
      expect((result.body as BookingResponse).commercialItem).toBeNull();
    }
    const detail = await request(server)
      .get(`/reservations/${r.id}`)
      .set('Authorization', auth())
      .expect(200);
    expect((detail.body as BookingResponse).notes).toBe('Original');
    expect(detail.text).not.toMatch(
      /normalizedPhone|normalizedEmail|passwordHash|internalNotes/,
    );
  });

  it('edición concurrente no reactiva una reserva cancelada', async () => {
    const r = await createReservation();
    const results = await Promise.all([
      request(server)
        .patch(`/reservations/${r.id}/status`)
        .set('Authorization', auth())
        .send({ status: 'CANCELLED' }),
      request(server)
        .patch(`/reservations/${r.id}`)
        .set('Authorization', auth())
        .send({ reservationAt: future(15) }),
    ]);
    expect(results[0].status).toBe(200);
    expect([200, 409]).toContain(results[1].status);
    expect(
      (await prisma.reservation.findUniqueOrThrow({ where: { id: r.id } }))
        .status,
    ).toBe('CANCELLED');
  });

  it('restricciones únicas de código y completitud son independientes del servicio', async () => {
    const rr = await createRequest({
      reservationAt: future(),
      numberOfPeople: 2,
    });
    const other = await createRequest();
    await expect(
      prisma.reservationRequest.update({
        where: { id: other.id },
        data: { code: rr.code },
      }),
    ).rejects.toThrow();
    await expect(
      prisma.reservationRequest.update({
        where: { id: rr.id },
        data: { status: 'INCOMPLETE_DATA' },
      }),
    ).rejects.toThrow();
    const r = await createReservation();
    const otherR = await createReservation();
    await expect(
      prisma.reservation.update({
        where: { id: otherR.id },
        data: { code: r.code },
      }),
    ).rejects.toThrow();
    await expect(
      prisma.reservation.update({
        where: { id: r.id },
        data: { numberOfPeople: 0 },
      }),
    ).rejects.toThrow();
  });

  it('solicitud histórica admite notas sin modificar su fecha', async () => {
    const rr = await createRequest({
      reservationAt: future(),
      numberOfPeople: 2,
    });
    const past = new Date(Date.now() - 86400000);
    await prisma.reservationRequest.update({
      where: { id: rr.id },
      data: { reservationAt: past },
    });
    const result = await request(server)
      .patch(`/reservation-requests/${rr.id}`)
      .set('Authorization', auth())
      .send({ comments: 'Nota histórica' })
      .expect(200);
    expect((result.body as BookingResponse).reservationAt).toBe(
      past.toISOString(),
    );
    await request(server)
      .patch(`/reservation-requests/${rr.id}`)
      .set('Authorization', auth())
      .send({ reservationAt: past.toISOString() })
      .expect(400);
  });

  const userId = async (role: RoleCode) =>
    (
      await prisma.user.findUniqueOrThrow({
        where: { email: `${role.toLowerCase()}@test.example` },
        select: { id: true },
      })
    ).id;
  const detail = async (id: string) =>
    (
      await request(server)
        .get(`/reservations/${id}`)
        .set('Authorization', auth())
        .expect(200)
    ).body as BookingResponse;

  it('ADMIN asigna OPERATOR/ADMIN, muestra responsable seguro y desasigna', async () => {
    const r = await createReservation();
    for (const role of [RoleCode.OPERATOR, RoleCode.ADMIN]) {
      const assignedUserId = await userId(role);
      const result = await request(server)
        .patch(`/reservations/${r.id}/assignee`)
        .set('Authorization', auth())
        .send({ assignedUserId })
        .expect(200);
      expect(result.body as BookingResponse).toMatchObject({
        assignedUserId,
        assignedUser: { id: assignedUserId, isActive: true, isEligible: true },
      });
      expect(result.text).not.toMatch(
        /passwordHash|sessionId|normalizedPhone|normalizedEmail|tokens/,
      );
    }
    const cleared = await request(server)
      .patch(`/reservations/${r.id}/assignee`)
      .set('Authorization', auth())
      .send({ assignedUserId: null })
      .expect(200);
    expect((cleared.body as BookingResponse).assignedUser).toBeNull();
    await request(server)
      .patch(`/reservations/${r.id}/assignee`)
      .set('Authorization', auth())
      .send({})
      .expect(400);
    await request(server)
      .patch(`/reservations/${r.id}/assignee`)
      .set('Authorization', auth())
      .send({ assignedUserId: randomUUID() })
      .expect(404);
  });

  it('rechaza responsables inactivos, OWNER y SUPPORT; conserva asignación histórica', async () => {
    const r = await createReservation();
    for (const role of [RoleCode.OWNER, RoleCode.SUPPORT])
      await request(server)
        .patch(`/reservations/${r.id}/assignee`)
        .set('Authorization', auth())
        .send({ assignedUserId: await userId(role) })
        .expect(400);
    const id = await userId(RoleCode.OPERATOR);
    await request(server)
      .patch(`/reservations/${r.id}/assignee`)
      .set('Authorization', auth())
      .send({ assignedUserId: id })
      .expect(200);
    await prisma.user.update({ where: { id }, data: { isActive: false } });
    try {
      expect((await detail(r.id)).assignedUser).toMatchObject({
        id,
        isActive: false,
        isEligible: false,
      });
      await request(server)
        .patch(`/reservations/${r.id}/assignee`)
        .set('Authorization', auth())
        .send({ assignedUserId: id })
        .expect(400);
    } finally {
      await prisma.user.update({ where: { id }, data: { isActive: true } });
    }
    const role = await prisma.role.findUniqueOrThrow({
      where: { code: RoleCode.OPERATOR },
    });
    await prisma.userRole.delete({
      where: { userId_roleId: { userId: id, roleId: role.id } },
    });
    try {
      expect((await detail(r.id)).assignedUser).toMatchObject({
        id,
        isActive: true,
        isEligible: false,
      });
    } finally {
      await prisma.userRole.create({ data: { userId: id, roleId: role.id } });
    }
  });

  it('OPERATOR solo toma reservas libres y libera su propia asignación', async () => {
    const r = await createReservation();
    const id = await userId(RoleCode.OPERATOR);
    const adminId = await userId(RoleCode.ADMIN);
    const endpoint = `/reservations/${r.id}/assignee`;
    await request(server)
      .patch(endpoint)
      .set('Authorization', auth(RoleCode.OPERATOR))
      .send({ assignedUserId: id })
      .expect(200);
    await request(server)
      .patch(endpoint)
      .set('Authorization', auth(RoleCode.OPERATOR))
      .send({ assignedUserId: adminId })
      .expect(403);
    await request(server)
      .patch(endpoint)
      .set('Authorization', auth(RoleCode.OPERATOR))
      .send({ assignedUserId: null })
      .expect(200);
    await request(server)
      .patch(endpoint)
      .set('Authorization', auth())
      .send({ assignedUserId: adminId })
      .expect(200);
    for (const assignedUserId of [null, id])
      await request(server)
        .patch(endpoint)
        .set('Authorization', auth(RoleCode.OPERATOR))
        .send({ assignedUserId })
        .expect(403);
    await request(server)
      .patch(`/reservations/${r.id}/status`)
      .set('Authorization', auth())
      .send({ status: 'CANCELLED' })
      .expect(200);
    await request(server)
      .patch(endpoint)
      .set('Authorization', auth())
      .send({ assignedUserId: null })
      .expect(409);
  });

  it.each([RoleCode.OWNER, RoleCode.SUPPORT])(
    '%s no usa las nuevas acciones',
    async (role) => {
      const r = await createReservation();
      await request(server)
        .patch(`/reservations/${r.id}/assignee`)
        .set('Authorization', auth(role))
        .send({ assignedUserId: null })
        .expect(403);
      await request(server)
        .post(`/reservations/${r.id}/notes`)
        .set('Authorization', auth(role))
        .send({ content: 'Test' })
        .expect(403);
      await request(server)
        .patch(`/reservations/${r.id}/reschedule`)
        .set('Authorization', auth(role))
        .send({ reservationAt: future(30) })
        .expect(403);
    },
  );

  it('acciones nuevas exigen token y recurso existente', async () => {
    const id = randomUUID();
    await request(server)
      .post(`/reservations/${id}/notes`)
      .send({ content: 'Test' })
      .expect(401);
    await request(server)
      .patch(`/reservations/${id}/assignee`)
      .send({ assignedUserId: null })
      .expect(401);
    await request(server)
      .patch(`/reservations/${id}/reschedule`)
      .send({ reservationAt: future(30) })
      .expect(401);
    await request(server)
      .post(`/reservations/${id}/notes`)
      .set('Authorization', auth())
      .send({ content: 'Test' })
      .expect(404);
    await request(server)
      .patch(`/reservations/${id}/assignee`)
      .set('Authorization', auth())
      .send({ assignedUserId: null })
      .expect(404);
    await request(server)
      .patch(`/reservations/${id}/reschedule`)
      .set('Authorization', auth())
      .send({ reservationAt: future(30) })
      .expect(404);
  });

  it('notas con autor JWT, orden estable y notes original compatible', async () => {
    const r = await createReservation({ notes: 'Texto original' });
    const ids: string[] = [];
    for (const role of [RoleCode.ADMIN, RoleCode.OPERATOR]) {
      const result = await request(server)
        .post(`/reservations/${r.id}/notes`)
        .set('Authorization', auth(role))
        .send({ content: ` ${role} nota ` })
        .expect(201);
      const note = result.body as {
        id: string;
        authorUserId: string;
        content: string;
      };
      expect(note.authorUserId).toBe(await userId(role));
      expect(note.content).toBe(`${role} nota`);
      ids.push(note.id);
    }
    const value = await detail(r.id);
    expect(value.notes).toBe('Texto original');
    expect(value.noteHistory?.map((note) => note.id)).toEqual(ids);
    await request(server)
      .post(`/reservations/${r.id}/notes`)
      .set('Authorization', auth())
      .send({ content: 'Test', authorUserId: await userId(RoleCode.OPERATOR) })
      .expect(400);
    await request(server)
      .post(`/reservations/${r.id}/notes`)
      .set('Authorization', auth())
      .send({ content: ' ' })
      .expect(400);
    await request(server)
      .patch(`/reservations/${r.id}/status`)
      .set('Authorization', auth())
      .send({ status: 'CANCELLED' })
      .expect(200);
    await request(server)
      .post(`/reservations/${r.id}/notes`)
      .set('Authorization', auth())
      .send({ content: 'Aclaración posterior' })
      .expect(201);
    const list = await request(server)
      .get('/reservations')
      .set('Authorization', auth())
      .query({ search: r.code })
      .expect(200);
    expect((list.body as BookingPage).data[0]).not.toHaveProperty(
      'noteHistory',
    );
  });

  it.each([RoleCode.ADMIN, RoleCode.OPERATOR])(
    '%s reprograma con historial y no duplica el mismo instante',
    async (role) => {
      const r = await createReservation();
      const at = future(30);
      const path = `/reservations/${r.id}/reschedule`;
      await request(server)
        .patch(path)
        .set('Authorization', auth(role))
        .send({ reservationAt: at, reason: ' Cambio solicitado ' })
        .expect(200);
      const after = await detail(r.id);
      expect(after).toMatchObject({
        code: r.code,
        reservationAt: at,
        status: 'RESCHEDULED',
      });
      expect(after.rescheduleHistory).toHaveLength(1);
      expect(after.rescheduleHistory?.[0]).toMatchObject({
        previousReservationAt: r.reservationAt,
        newReservationAt: at,
        reason: 'Cambio solicitado',
        changedByUserId: await userId(role),
      });
      await request(server)
        .patch(path)
        .set('Authorization', auth(role))
        .send({ reservationAt: at })
        .expect(200);
      expect((await detail(r.id)).rescheduleHistory).toHaveLength(1);
      await request(server)
        .patch(path)
        .set('Authorization', auth(role))
        .send({ reservationAt: '2000-01-01T00:00:00Z' })
        .expect(400);
      // El PATCH anterior tampoco puede saltarse el historial.
      await request(server)
        .patch(`/reservations/${r.id}`)
        .set('Authorization', auth(role))
        .send({ reservationAt: future(31), notes: 'Nota general' })
        .expect(200);
      const again = await detail(r.id);
      expect(again.rescheduleHistory).toHaveLength(2);
      expect(again.notes).toBe('Nota general');
    },
  );

  it('UPCOMING permite edición y reprogramación; estado RESCHEDULED no se asigna directamente', async () => {
    const r = await createReservation();
    await request(server)
      .patch(`/reservations/${r.id}/status`)
      .set('Authorization', auth())
      .send({ status: 'UPCOMING' })
      .expect(200);
    await request(server)
      .patch(`/reservations/${r.id}`)
      .set('Authorization', auth())
      .send({ notes: 'Próxima' })
      .expect(200);
    await request(server)
      .patch(`/reservations/${r.id}/status`)
      .set('Authorization', auth())
      .send({ status: 'RESCHEDULED' })
      .expect(400);
    await request(server)
      .patch(`/reservations/${r.id}/reschedule`)
      .set('Authorization', auth())
      .send({ reservationAt: future(20) })
      .expect(200);
    await request(server)
      .patch(`/reservations/${r.id}/status`)
      .set('Authorization', auth())
      .send({ status: 'CONFIRMED' })
      .expect(200);
    await request(server)
      .patch(`/reservations/${r.id}/status`)
      .set('Authorization', auth())
      .send({ status: 'CANCELLED' })
      .expect(200);
    await request(server)
      .patch(`/reservations/${r.id}/reschedule`)
      .set('Authorization', auth())
      .send({ reservationAt: future(40) })
      .expect(409);
  });

  it('filtros combinables, búsqueda y canceladas sin cambiar default', async () => {
    const r = await createReservation({ commercialItemId: itemId });
    const assignedUserId = await userId(RoleCode.OPERATOR);
    await request(server)
      .patch(`/reservations/${r.id}/assignee`)
      .set('Authorization', auth())
      .send({ assignedUserId })
      .expect(200);
    for (const search of [r.code, 'ReservaTest', '987654321']) {
      const result = await request(server)
        .get('/reservations')
        .set('Authorization', auth())
        .query({
          search,
          assignedUserId,
          commercialItemId: itemId,
          customerId,
          status: 'CONFIRMED',
          dateFrom: future(6),
          dateTo: future(8),
          limit: 100,
        })
        .expect(200);
      expect(
        (result.body as BookingPage).data.some((row) => row.id === r.id),
      ).toBe(true);
    }
    await request(server)
      .patch(`/reservations/${r.id}/status`)
      .set('Authorization', auth())
      .send({ status: 'CANCELLED' })
      .expect(200);
    for (const extra of [
      {},
      { status: 'CANCELLED' },
      { excludeCancelled: false },
    ]) {
      const result = await request(server)
        .get('/reservations')
        .set('Authorization', auth())
        .query({ search: r.code, ...extra })
        .expect(200);
      expect((result.body as BookingPage).data.map((row) => row.id)).toEqual([
        r.id,
      ]);
    }
    const hidden = await request(server)
      .get('/reservations')
      .set('Authorization', auth())
      .query({ search: r.code, excludeCancelled: true })
      .expect(200);
    expect((hidden.body as BookingPage).data).toEqual([]);
    await request(server)
      .get('/reservations')
      .set('Authorization', auth())
      .query({ status: 'CANCELLED', excludeCancelled: true })
      .expect(400);
  });

  it('reprogramaciones concurrentes conservan una cadena completa de fechas', async () => {
    const r = await createReservation();
    const dates = [future(33), future(34)];
    const results = await Promise.all(
      dates.map((reservationAt) =>
        request(server)
          .patch(`/reservations/${r.id}/reschedule`)
          .set('Authorization', auth())
          .send({ reservationAt }),
      ),
    );
    expect(results.map((result) => result.status)).toEqual([200, 200]);
    const after = await detail(r.id);
    const history = after.rescheduleHistory!;
    expect(history).toHaveLength(2);
    const first = history.find(
      (row) => row.previousReservationAt === r.reservationAt,
    )!;
    const second = history.find(
      (row) => row.previousReservationAt === first.newReservationAt,
    )!;
    expect(second.newReservationAt).toBe(after.reservationAt);
  });

  it('cancelación concurrente deja estado final y no crea historial parcial', async () => {
    const r = await createReservation();
    const results = await Promise.all([
      request(server)
        .patch(`/reservations/${r.id}/status`)
        .set('Authorization', auth())
        .send({ status: 'CANCELLED' }),
      request(server)
        .patch(`/reservations/${r.id}/reschedule`)
        .set('Authorization', auth())
        .send({ reservationAt: future(50) }),
    ]);
    expect(results[0].status).toBe(200);
    expect([200, 409]).toContain(results[1].status);
    const after = await detail(r.id);
    expect(after.status).toBe('CANCELLED');
    expect(after.rescheduleHistory).toHaveLength(
      results[1].status === 200 ? 1 : 0,
    );
  });

  it('dos operadores no pueden apropiarse de la misma reserva libre', async () => {
    const role = await prisma.role.findUniqueOrThrow({
      where: { code: 'OPERATOR' },
    });
    const user = await prisma.user.create({
      data: {
        firstName: 'Otro',
        lastName: 'Operador',
        email: 'other-operator@test.example',
        passwordHash: await bcrypt.hash(password, 4),
        roles: { create: { roleId: role.id } },
      },
    });
    const login = await request(server)
      .post('/auth/login')
      .send({ email: user.email, password })
      .expect(201);
    const r = await createReservation();
    const firstId = await userId(RoleCode.OPERATOR);
    const results = await Promise.all([
      request(server)
        .patch(`/reservations/${r.id}/assignee`)
        .set('Authorization', auth(RoleCode.OPERATOR))
        .send({ assignedUserId: firstId }),
      request(server)
        .patch(`/reservations/${r.id}/assignee`)
        .set('Authorization', `Bearer ${(login.body as Tokens).accessToken}`)
        .send({ assignedUserId: user.id }),
    ]);
    expect(results.map((result) => result.status).sort()).toEqual([200, 403]);
    expect([firstId, user.id]).toContain((await detail(r.id)).assignedUserId);
  });

  it('restricciones conservan autores/historial y SetNull solo elimina asignación', async () => {
    const r = await createReservation();
    const user = await prisma.user.create({
      data: {
        firstName: 'Temporal',
        lastName: 'Test',
        email: 'temporary@test.example',
        passwordHash: 'fixture',
      },
    });
    await prisma.reservation.update({
      where: { id: r.id },
      data: { assignedUserId: user.id },
    });
    await prisma.user.delete({ where: { id: user.id } });
    expect((await detail(r.id)).assignedUserId).toBeNull();
    await request(server)
      .post(`/reservations/${r.id}/notes`)
      .set('Authorization', auth())
      .send({ content: 'Historial' })
      .expect(201);
    await expect(
      prisma.reservation.delete({ where: { id: r.id } }),
    ).rejects.toThrow();
    await expect(
      prisma.user.delete({ where: { id: await userId(RoleCode.ADMIN) } }),
    ).rejects.toThrow();
    await request(server)
      .patch(`/reservations/${r.id}/reschedule`)
      .set('Authorization', auth())
      .send({ reservationAt: future(60) })
      .expect(200);
    expect((await detail(r.id)).rescheduleHistory).toHaveLength(1);
  });

  it('APIs existentes y login/refresh/logout siguen operativos', async () => {
    for (const path of [
      '/users',
      '/customers',
      '/commercial-items',
      '/restaurant-config',
      '/auth/me',
    ])
      await request(server).get(path).set('Authorization', auth()).expect(200);
    await request(server).get('/health').expect(200);
    const login = await request(server)
      .post('/auth/login')
      .send({ email: 'admin@test.example', password })
      .expect(201);
    const initial = login.body as Tokens;
    const refresh = await request(server)
      .post('/auth/refresh')
      .send({ refreshToken: initial.refreshToken })
      .expect(201);
    const rotated = refresh.body as Tokens;
    expect(rotated.refreshToken).not.toBe(initial.refreshToken);
    await request(server)
      .post('/auth/refresh')
      .send({ refreshToken: initial.refreshToken })
      .expect(401);
    await request(server)
      .post('/auth/logout')
      .set('Authorization', `Bearer ${rotated.accessToken}`)
      .expect(201);
    await request(server)
      .get('/reservations')
      .set('Authorization', `Bearer ${rotated.accessToken}`)
      .expect(401);
    await request(server)
      .post('/auth/refresh')
      .send({ refreshToken: rotated.refreshToken })
      .expect(401);
  });
  it.each([1, 7, 31])(
    'cierre: rango calendario de %i días incluye inicio y excluye fin',
    async (days) => {
      const start = new Date(
        Date.UTC(new Date().getUTCFullYear() + days, 0, 1),
      );
      const end = new Date(start.getTime() + days * 86400000);
      const included = await createReservation({
        reservationAt: start.toISOString(),
      });
      await createReservation({ reservationAt: end.toISOString() });
      const result = await request(server)
        .get('/reservations')
        .set('Authorization', auth())
        .query({ dateFrom: start.toISOString(), dateTo: end.toISOString() })
        .expect(200);
      expect((result.body as BookingPage).data.map((row) => row.id)).toEqual([
        included.id,
      ]);
    },
  );
  registerSprint2ClosureTests({ server: () => server, auth, app: () => app });
  registerMessagingCoreTests({
    server: () => server,
    auth,
    app: () => app,
    prisma: () => prisma,
  });
  registerWhatsAppTests({
    server: () => server,
    auth,
    app: () => app,
    prisma: () => prisma,
  });
  registerMessengerTests({
    server: () => server,
    auth,
    app: () => app,
    prisma: () => prisma,
  });
  registerSamantaTests({
    server: () => server,
    auth,
    app: () => app,
    prisma: () => prisma,
  });
  registerInstagramTests({
    server: () => server,
    auth,
    app: () => app,
    prisma: () => prisma,
  });
  registerEmailTests({ app: () => app, prisma: () => prisma });
  registerSamantaMenuTests({ app: () => app, prisma: () => prisma });
  registerOwnerApprovalTests({
    app: () => app,
    prisma: () => prisma,
    server: () => server,
    auth,
  });
  registerContactPhotoTests({
    app: () => app,
    prisma: () => prisma,
    server: () => server,
    auth,
  });
  registerCatalogPhotoTests({
    app: () => app,
    prisma: () => prisma,
    server: () => server,
    auth,
  });
  registerHandoffNoticeTests({ app: () => app, prisma: () => prisma });
});
