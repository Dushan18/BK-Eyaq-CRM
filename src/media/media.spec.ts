import 'reflect-metadata';
import type { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import request from 'supertest';
import type { App } from 'supertest/types';
import { CATALOG_FILE, detectImage, MAX_IMAGE_BYTES } from './media-files';
import { MediaController } from './media.controller';
import { MediaConfig, parseMediaBaseUrl } from './media.config';
import { MediaStorageService } from './media-storage.service';

// Smallest valid headers of each format, padded so they look like real files.
const JPEG = Buffer.concat([
  Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]),
  Buffer.from('JFIF\0'),
  Buffer.alloc(64, 1),
  Buffer.from([0xff, 0xd9]),
]);
const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from([0x00, 0x00, 0x00, 0x0d]),
  Buffer.from('IHDR'),
  Buffer.alloc(64, 2),
]);
const config = (values: Record<string, string>) =>
  new MediaConfig(new ConfigService(values));

describe('Fotos: formato por bytes mágicos', () => {
  it('reconoce JPEG y PNG por su contenido', () => {
    expect(detectImage(JPEG)).toEqual({
      extension: 'jpg',
      mimeType: 'image/jpeg',
    });
    expect(detectImage(PNG)).toEqual({
      extension: 'png',
      mimeType: 'image/png',
    });
  });

  it.each([
    ['GIF', Buffer.from('GIF89a......................')],
    ['WebP', Buffer.from('RIFF....WEBPVP8 ............')],
    ['SVG', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>')],
    ['HTML renombrado a .jpg', Buffer.from('<html><script>alert(1)</script>')],
    ['vacío', Buffer.alloc(0)],
    ['JPEG truncado', Buffer.from([0xff, 0xd8])],
    ['PNG sin IHDR', Buffer.concat([PNG.subarray(0, 8), Buffer.alloc(16)])],
  ])('rechaza %s', (_, buffer) => {
    expect(detectImage(buffer)).toBeNull();
  });

  it('el límite es el de WhatsApp: 5 MB', () => {
    expect(MAX_IMAGE_BYTES).toBe(5 * 1024 * 1024);
  });

  it.each([
    '../../etc/passwd',
    '..\\..\\windows\\win.ini',
    '0b7c5d4e-1f2a-4b3c-8d9e-0f1a2b3c4d5e.svg',
    '0b7c5d4e-1f2a-4b3c-8d9e-0f1a2b3c4d5e.jpg/..',
    '0B7C5D4E-1F2A-4B3C-8D9E-0F1A2B3C4D5E.jpg',
    '.0b7c5d4e-1f2a-4b3c-8d9e-0f1a2b3c4d5e.tmp',
    'catalog',
    '',
  ])('solo sirve nombres generados por el backend: rechaza %p', (name) => {
    expect(CATALOG_FILE.test(name)).toBe(false);
  });
});

describe('Fotos: configuración', () => {
  it('por defecto ./uploads y http://localhost:3000/media', () => {
    const media = config({});
    expect(media.dir).toBe(resolve(process.cwd(), 'uploads'));
    expect(media.catalogDir).toBe(join(media.dir, 'catalog'));
    expect(media.catalogBaseUrl).toBe('http://localhost:3000/media/catalog');
  });

  it('acepta una ruta absoluta y quita la barra final de la URL', () => {
    const dir = resolve(tmpdir(), 'crm-media');
    const media = config({
      MEDIA_DIR: dir,
      MEDIA_PUBLIC_BASE_URL: 'https://api.example.com/media/',
    });
    expect(media.dir).toBe(dir);
    expect(media.publicBaseUrl).toBe('https://api.example.com/media');
  });

  it.each([
    'ftp://api.example.com/media',
    'api.example.com/media',
    'https://api.example.com/media?x=1',
    'https://user:pass@api.example.com/media',
  ])('rechaza MEDIA_PUBLIC_BASE_URL %s', (value) => {
    expect(() => parseMediaBaseUrl(value)).toThrow('MEDIA_PUBLIC_BASE_URL');
  });
});

describe('Fotos: almacenamiento y servicio público', () => {
  let dir: string;
  let media: MediaConfig;
  let storage: MediaStorageService;
  let app: INestApplication;
  let server: App;

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'crm-media-test-'));
    media = config({
      MEDIA_DIR: dir,
      MEDIA_PUBLIC_BASE_URL: 'https://api.example.com/media',
    });
    storage = new MediaStorageService(media);
    const fixture = await Test.createTestingModule({
      controllers: [MediaController],
      providers: [{ provide: MediaStorageService, useValue: storage }],
    }).compile();
    app = fixture.createNestApplication();
    await app.init();
    server = app.getHttpServer() as App;
  });

  afterAll(async () => {
    await app?.close();
    await rm(dir, { recursive: true, force: true });
  });

  it('guarda con nombre <uuid>.<ext> en catalog/ sin dejar temporales', async () => {
    const stored = await storage.saveCatalogImage(JPEG, {
      extension: 'jpg',
      mimeType: 'image/jpeg',
    });
    expect(CATALOG_FILE.test(stored.fileName)).toBe(true);
    expect(stored.url).toBe(
      `https://api.example.com/media/catalog/${stored.fileName}`,
    );
    expect(await readFile(join(dir, 'catalog', stored.fileName))).toEqual(JPEG);
    expect(
      (await readdir(join(dir, 'catalog'))).filter((name) =>
        name.endsWith('.tmp'),
      ),
    ).toEqual([]);
  });

  it('reconoce solo sus propias URLs y borra el archivo', async () => {
    const stored = await storage.saveCatalogImage(PNG, {
      extension: 'png',
      mimeType: 'image/png',
    });
    expect(storage.localCatalogFile(stored.url)).toBe(stored.fileName);
    expect(
      storage.localCatalogFile(`https://cdn.example.com/${stored.fileName}`),
    ).toBeNull();
    expect(
      storage.localCatalogFile(
        'https://api.example.com/media/catalog/../../.env',
      ),
    ).toBeNull();
    await storage.removeCatalogFile(stored.fileName);
    expect(await readdir(join(dir, 'catalog'))).not.toContain(stored.fileName);
    // Removing twice (or a name that never existed) is harmless.
    await expect(
      storage.removeCatalogFile(stored.fileName),
    ).resolves.toBeUndefined();
  });

  it('GET /media/catalog/:file sirve la foto con caché y nosniff, sin JWT', async () => {
    const stored = await storage.saveCatalogImage(PNG, {
      extension: 'png',
      mimeType: 'image/png',
    });
    const response = await request(server)
      .get(`/media/catalog/${stored.fileName}`)
      .buffer(true)
      .parse((res, done) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => done(null, Buffer.concat(chunks)));
      })
      .expect(200);
    expect(response.headers['content-type']).toBe('image/png');
    expect(response.headers['cache-control']).toBe('public, max-age=86400');
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    expect(response.headers['content-length']).toBe(String(PNG.length));
    expect(response.body).toEqual(PNG);
  });

  it.each([
    '/media/catalog/0b7c5d4e-1f2a-4b3c-8d9e-0f1a2b3c4d5e.jpg',
    '/media/catalog/..%2F..%2Fpackage.json',
    '/media/catalog/%2e%2e',
    '/media/catalog/',
    '/media/catalog',
    '/media/',
  ])('404 sin revelar nada: %s', async (path) => {
    await request(server).get(path).expect(404);
  });

  it('no sirve archivos que no sean fotos aunque estén en la carpeta', async () => {
    await writeFile(join(dir, 'catalog', 'notas.txt'), 'secreto');
    await request(server).get('/media/catalog/notas.txt').expect(404);
  });
});
