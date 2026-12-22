import 'reflect-metadata';
import {
  ConflictException,
  type CanActivate,
  type ExecutionContext,
  type INestApplication,
  ValidationPipe,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types';
import { RoleCode } from '../../generated/prisma/enums';
import { AccessTokenGuard } from '../auth/guards/access-token.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import type { PrismaService } from '../database/prisma.service';
import type { MediaStorageService } from '../media/media-storage.service';
import { MAX_IMAGE_BYTES } from '../media/media-files';
import { CommercialItemImagesController } from './commercial-item-images.controller';
import {
  CommercialItemImagesService,
  validateCatalogPhoto,
} from './commercial-item-images.service';
import type { CommercialItemsService } from './commercial-items.service';

jest.mock('../database/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

const JPEG = Buffer.concat([
  Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
  Buffer.alloc(64, 1),
]);
const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from([0, 0, 0, 13]),
  Buffer.from('IHDR'),
  Buffer.alloc(32, 2),
]);
const file = (buffer: Buffer) => ({ buffer, size: buffer.length });
const itemId = '22222222-2222-4222-8222-222222222222';
const imageId = '33333333-3333-4333-8333-333333333333';

describe('Fotos del catálogo: validación del archivo', () => {
  it('acepta JPEG y PNG por sus bytes', () => {
    expect(validateCatalogPhoto(file(JPEG)).extension).toBe('jpg');
    expect(validateCatalogPhoto(file(PNG)).extension).toBe('png');
  });

  it.each([
    ['sin archivo', undefined, 'Adjunta una foto en el campo file'],
    ['vacío', file(Buffer.alloc(0)), 'La foto está vacía'],
    [
      'más de 5 MB',
      file(Buffer.concat([JPEG, Buffer.alloc(MAX_IMAGE_BYTES)])),
      'La foto no puede superar 5 MB',
    ],
    [
      'un GIF con Content-Type image/jpeg',
      {
        ...file(Buffer.from('GIF89a' + 'x'.repeat(40))),
        mimetype: 'image/jpeg',
      },
      'La foto debe ser una imagen JPEG o PNG',
    ],
    [
      'un SVG',
      file(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')),
      'La foto debe ser una imagen JPEG o PNG',
    ],
  ])('rechaza %s con 400 en español', (_, input, message) => {
    expect(() => validateCatalogPhoto(input)).toThrow(message);
  });
});

describe('Fotos del catálogo: servicio (base simulada)', () => {
  const stored = {
    fileName: '0b7c5d4e-1f2a-4b3c-8d9e-0f1a2b3c4d5e.jpg',
    url: 'https://api.example.com/media/catalog/0b7c5d4e-1f2a-4b3c-8d9e-0f1a2b3c4d5e.jpg',
  };
  const setup = (existing: { isPrimary: boolean; displayOrder: number }[]) => {
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([{ id: itemId }]),
      commercialItemImage: {
        findMany: jest.fn().mockResolvedValue(existing),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        create: jest.fn().mockResolvedValue({}),
      },
    };
    const prisma = {
      commercialItem: {
        findUnique: jest.fn().mockResolvedValue({ id: itemId }),
      },
      commercialItemImage: {
        count: jest.fn().mockResolvedValue(existing.length),
      },
      $transaction: jest.fn((operation: (client: unknown) => unknown) =>
        operation(tx),
      ),
    };
    const storage = {
      saveCatalogImage: jest.fn().mockResolvedValue(stored),
      removeCatalogFile: jest.fn().mockResolvedValue(undefined),
    };
    const items = { findOne: jest.fn().mockResolvedValue({ id: itemId }) };
    const service = new CommercialItemImagesService(
      prisma as unknown as PrismaService,
      storage as unknown as MediaStorageService,
      items as unknown as CommercialItemsService,
    );
    return { service, tx, prisma, storage, items };
  };

  it('la primera foto queda principal y la respuesta es el elemento completo', async () => {
    const { service, tx, storage, items } = setup([]);
    await expect(
      service.upload(itemId, file(JPEG), { altTextEs: '  Lomo  ' }),
    ).resolves.toEqual({ id: itemId });
    expect(storage.saveCatalogImage).toHaveBeenCalledWith(JPEG, {
      extension: 'jpg',
      mimeType: 'image/jpeg',
    });
    expect(tx.commercialItemImage.create).toHaveBeenCalledWith({
      data: {
        commercialItemId: itemId,
        url: stored.url,
        altTextEs: 'Lomo',
        isPrimary: true,
        displayOrder: 0,
      },
    });
    expect(items.findOne).toHaveBeenCalledWith(itemId);
  });

  it('isPrimary "true" quita la principal anterior; sin él, la nueva va al final', async () => {
    const existing = [
      { isPrimary: true, displayOrder: 0 },
      { isPrimary: false, displayOrder: 4 },
    ];
    const first = setup(existing);
    await first.service.upload(itemId, file(PNG), {});
    expect(first.tx.commercialItemImage.updateMany).not.toHaveBeenCalled();
    expect(first.tx.commercialItemImage.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        isPrimary: false,
        displayOrder: 5,
        altTextEs: null,
      }) as unknown,
    });
    const second = setup(existing);
    await second.service.upload(itemId, file(PNG), { isPrimary: 'true' });
    expect(second.tx.commercialItemImage.updateMany).toHaveBeenCalledWith({
      where: { commercialItemId: itemId, isPrimary: true },
      data: { isPrimary: false },
    });
  });

  it('con 5 fotos responde 409 sin escribir ningún archivo', async () => {
    const { service, storage } = setup(
      Array.from({ length: 5 }, (_, index) => ({
        isPrimary: index === 0,
        displayOrder: index,
      })),
    );
    await expect(service.upload(itemId, file(JPEG), {})).rejects.toThrow(
      new ConflictException('Máximo 5 fotos por servicio'),
    );
    expect(storage.saveCatalogImage).not.toHaveBeenCalled();
  });

  it('si la transacción falla, borra el archivo ya escrito', async () => {
    const { service, tx, storage } = setup([]);
    // A concurrent upload took the last slot between the check and the lock.
    tx.commercialItemImage.findMany.mockResolvedValue(
      Array.from({ length: 5 }, () => ({ isPrimary: false, displayOrder: 0 })),
    );
    await expect(service.upload(itemId, file(JPEG), {})).rejects.toThrow(
      'Máximo 5 fotos por servicio',
    );
    expect(storage.removeCatalogFile).toHaveBeenCalledWith(stored.fileName);
  });

  it('un archivo inválido no toca la base ni el disco', async () => {
    const { service, prisma, storage } = setup([]);
    await expect(
      service.upload(itemId, file(Buffer.from('<html>')), {}),
    ).rejects.toThrow('JPEG o PNG');
    expect(prisma.commercialItemImage.count).not.toHaveBeenCalled();
    expect(storage.saveCatalogImage).not.toHaveBeenCalled();
  });
});

describe('Fotos del catálogo: rutas multipart', () => {
  let app: INestApplication;
  let server: App;
  const images = {
    upload: jest.fn().mockResolvedValue({ id: itemId, images: [] }),
    remove: jest.fn().mockResolvedValue({ id: itemId, images: [] }),
    setPrimary: jest.fn().mockResolvedValue({ id: itemId, images: [] }),
  };

  class TestAccessTokenGuard implements CanActivate {
    canActivate(context: ExecutionContext) {
      const req = context.switchToHttp().getRequest<{
        headers: Record<string, string | undefined>;
        user?: unknown;
      }>();
      const role = req.headers['x-test-role'];
      if (!role) return false;
      req.user = {
        id: 'user',
        sessionId: 'session',
        firstName: 'T',
        lastName: 'U',
        email: 't@example.com',
        roles: [role as RoleCode],
      };
      return true;
    }
  }

  beforeAll(async () => {
    const fixture = await Test.createTestingModule({
      controllers: [CommercialItemImagesController],
      providers: [
        { provide: CommercialItemImagesService, useValue: images },
        RolesGuard,
      ],
    })
      .overrideGuard(AccessTokenGuard)
      .useClass(TestAccessTokenGuard)
      .compile();
    app = fixture.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    await app.init();
    server = app.getHttpServer() as App;
  });
  afterAll(() => app.close());
  beforeEach(() => jest.clearAllMocks());

  it('ADMIN sube con 200 y el servicio recibe los bytes y los campos', async () => {
    await request(server)
      .post(`/commercial-items/${itemId}/images`)
      .set('x-test-role', RoleCode.ADMIN)
      .field('altTextEs', 'Lomo saltado')
      .field('isPrimary', 'true')
      .attach('file', JPEG, { filename: 'foto.jpg', contentType: 'image/jpeg' })
      .expect(200);
    const [id, uploaded, dto] = images.upload.mock.calls[0] as [
      string,
      { buffer: Buffer; size: number },
      unknown,
    ];
    expect(id).toBe(itemId);
    expect(uploaded.buffer.equals(JPEG)).toBe(true);
    expect(dto).toEqual({ altTextEs: 'Lomo saltado', isPrimary: 'true' });
  });

  it.each([RoleCode.OWNER, RoleCode.OPERATOR])(
    '%s no puede subir fotos',
    async (role) => {
      await request(server)
        .post(`/commercial-items/${itemId}/images`)
        .set('x-test-role', role)
        .attach('file', JPEG, 'foto.jpg')
        .expect(403);
      expect(images.upload).not.toHaveBeenCalled();
    },
  );

  it('más de 5 MB es 400 en español, no 413', async () => {
    const response = await request(server)
      .post(`/commercial-items/${itemId}/images`)
      .set('x-test-role', RoleCode.ADMIN)
      .attach('file', Buffer.alloc(MAX_IMAGE_BYTES + 1, 0xff), 'grande.jpg')
      .expect(400);
    expect((response.body as { message: string }).message).toBe(
      'La foto no puede superar 5 MB',
    );
    expect(images.upload).not.toHaveBeenCalled();
  });

  it.each([
    ['otro campo de archivo', 'imagen'],
    ['dos archivos', 'file'],
  ])('rechaza %s con 400', async (label, field) => {
    let call = request(server)
      .post(`/commercial-items/${itemId}/images`)
      .set('x-test-role', RoleCode.ADMIN)
      .attach(field, JPEG, 'a.jpg');
    if (label === 'dos archivos') call = call.attach('file', PNG, 'b.png');
    const response = await call.expect(400);
    expect((response.body as { message: string }).message).toBe(
      'Envía una sola foto JPEG o PNG en el campo file',
    );
  });

  it('valida isPrimary y rechaza campos desconocidos', async () => {
    await request(server)
      .post(`/commercial-items/${itemId}/images`)
      .set('x-test-role', RoleCode.ADMIN)
      .field('isPrimary', 'si')
      .attach('file', JPEG, 'foto.jpg')
      .expect(400);
    await request(server)
      .post(`/commercial-items/${itemId}/images`)
      .set('x-test-role', RoleCode.ADMIN)
      .field('url', 'https://evil.example.com/x.jpg')
      .attach('file', JPEG, 'foto.jpg')
      .expect(400);
    await request(server)
      .post(`/commercial-items/${itemId}/images`)
      .set('x-test-role', RoleCode.ADMIN)
      .field('altTextEs', 'x'.repeat(301))
      .attach('file', JPEG, 'foto.jpg')
      .expect(400);
    expect(images.upload).not.toHaveBeenCalled();
  });

  it('DELETE y PATCH primary responden 200 con el elemento', async () => {
    await request(server)
      .delete(`/commercial-items/${itemId}/images/${imageId}`)
      .set('x-test-role', RoleCode.ADMIN)
      .expect(200);
    expect(images.remove).toHaveBeenCalledWith(itemId, imageId);
    await request(server)
      .patch(`/commercial-items/${itemId}/images/${imageId}/primary`)
      .set('x-test-role', RoleCode.ADMIN)
      .expect(200);
    expect(images.setPrimary).toHaveBeenCalledWith(itemId, imageId);
    await request(server)
      .delete(`/commercial-items/${itemId}/images/no-es-uuid`)
      .set('x-test-role', RoleCode.ADMIN)
      .expect(400);
  });
});
