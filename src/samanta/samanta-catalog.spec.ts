import { Logger } from '@nestjs/common';
import type { PrismaService } from '../database/prisma.service';
import {
  catalogImages,
  MENU_TOOLS,
  SamantaCatalogService,
  visibleItemWhere,
} from './samanta-catalog';

jest.mock('../database/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

// The database is a test double: these tests cover validation and the shape of what
// goes back to OpenAI. The real queries run against PostgreSQL in the integration suite.
const fakePrisma = (rows: unknown[] = []) => {
  const findMany = jest.fn().mockResolvedValue(rows);
  const prisma = {
    restaurantConfig: {
      findUnique: jest
        .fn()
        .mockResolvedValue({ currency: 'PEN', timeZone: 'America/Lima' }),
    },
    commercialItem: {
      findMany,
      count: jest.fn().mockResolvedValue(rows.length),
    },
    commercialCategory: { findMany: jest.fn().mockResolvedValue([]) },
  };
  return { prisma, findMany };
};
const service = (rows?: unknown[]) => {
  const fake = fakePrisma(rows);
  return {
    ...fake,
    catalog: new SamantaCatalogService(fake.prisma as unknown as PrismaService),
  };
};
// The arguments of the first findMany call.
const query = (findMany: jest.Mock) =>
  (findMany.mock.calls as [{ where: unknown; select: unknown }][])[0][0];
const decimal = (value: string) => ({ toFixed: () => value });
const row = (extra: object = {}) => ({
  id: '11111111-1111-4111-8111-111111111111',
  type: 'DISH',
  nameEs: 'Pollo a la brasa',
  nameEn: 'Rotisserie chicken',
  descriptionEs: 'Con papas y ensalada',
  descriptionEn: null,
  basePrice: decimal('45.00'),
  displayOrder: 0,
  category: { nameEs: 'Pollos', nameEn: null },
  variants: [{ nameEs: '1/4', nameEn: null, price: decimal('25.00') }],
  promotionDetail: null,
  images: [],
  ...extra,
});

describe('Samanta: herramientas de la carta (validación, sin base de datos real)', () => {
  beforeEach(() =>
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined),
  );
  afterEach(() => jest.restoreAllMocks());

  it.each([
    ['JSON inválido', 'search_menu_items', '{'],
    ['no es un objeto', 'search_menu_items', '[]'],
    [
      'falta un argumento',
      'search_menu_items',
      '{"language":"es","query":"pollo"}',
    ],
    [
      'argumento extra',
      'get_menu_categories',
      '{"language":"es","sql":"DELETE FROM commercial_items"}',
    ],
    ['idioma desconocido', 'get_menu_categories', '{"language":"fr"}'],
    [
      'página 0',
      'get_restaurant_menu',
      '{"language":"es","category":null,"page":0}',
    ],
    [
      'página 21',
      'get_restaurant_menu',
      '{"language":"es","category":null,"page":21}',
    ],
    [
      'búsqueda vacía',
      'search_menu_items',
      '{"language":"es","query":" ","type":null}',
    ],
    [
      'tipo desconocido',
      'search_menu_items',
      '{"language":"es","query":"pollo","type":"DRINK"}',
    ],
    [
      'id que no es UUID',
      'get_menu_item_details',
      '{"language":"es","itemId":"1 OR 1=1","name":null}',
    ],
    [
      'sin id ni nombre',
      'get_menu_item_details',
      '{"language":"es","itemId":null,"name":null}',
    ],
  ])('rechaza %s sin consultar la base', async (_, name, args) => {
    const { catalog, findMany } = service();
    await expect(catalog.execute(name, args)).resolves.toEqual({
      error: 'INVALID_ARGUMENTS',
    });
    expect(findMany).not.toHaveBeenCalled();
  });

  it('una herramienta desconocida no ejecuta nada', async () => {
    const { catalog, findMany } = service();
    await expect(
      catalog.execute('run_sql', '{"language":"es"}'),
    ).resolves.toEqual({ error: 'UNKNOWN_TOOL' });
    expect(findMany).not.toHaveBeenCalled();
  });

  it('un error de la base se devuelve como CATALOG_UNAVAILABLE, sin lanzar', async () => {
    const { catalog, findMany } = service();
    findMany.mockRejectedValueOnce(new Error('P1001: database down'));
    await expect(
      catalog.execute(
        'search_menu_items',
        '{"language":"es","query":"pollo","type":null}',
      ),
    ).resolves.toEqual({ error: 'CATALOG_UNAVAILABLE' });
  });

  it('la búsqueda filtra por el catálogo visible y devuelve precios con moneda', async () => {
    const { catalog, findMany } = service();
    // Items with every word, then (few) items with any word.
    findMany.mockResolvedValueOnce([row()]).mockResolvedValueOnce([]);
    const result = await catalog.execute(
      'search_menu_items',
      '{"language":"es","query":"¿Tienen pollo a la brasa?","type":null}',
    );
    expect(result).toEqual({
      currency: 'PEN',
      query: '¿Tienen pollo a la brasa?',
      items: [
        {
          id: '11111111-1111-4111-8111-111111111111',
          name: 'Pollo a la brasa',
          type: 'DISH',
          category: 'Pollos',
          description: 'Con papas y ensalada',
          price: '45.00',
          promotionalPrice: null,
          variants: [{ name: '1/4', price: '25.00' }],
          hasImage: false,
        },
      ],
    });
    const where = query(findMany).where as { AND: unknown[] };
    // First condition: the same visibility filter as the rest of the backend.
    expect(where.AND[0]).toMatchObject({
      isActive: true,
      approvalStatus: 'APPROVED',
      category: { isActive: true },
    });
    // Stopwords and short words are not searched.
    expect(JSON.stringify(where.AND[1])).not.toContain('"tienen"');
    expect(JSON.stringify(where.AND[1])).toContain('"pollo"');
    expect(JSON.stringify(where.AND[1])).toContain('"brasa"');
  });

  it('nunca pide ni devuelve observaciones internas', async () => {
    const { catalog, findMany } = service([
      {
        ...row(),
        conditions: null,
        availabilityNote: null,
        faqs: [],
        schedules: [],
        images: [{ id: '33333333-3333-4333-8333-333333333333' }],
        eventDetail: null,
        internalNotes: 'Margen 70 % · proveedor X',
      },
    ]);
    const result = await catalog.execute(
      'get_menu_item_details',
      '{"language":"es","itemId":"11111111-1111-4111-8111-111111111111","name":null}',
    );
    expect(JSON.stringify(query(findMany).select)).not.toContain(
      'internalNotes',
    );
    expect(JSON.stringify(result)).not.toContain('Margen');
    // Whether there is a photo, never its URL: the backend sends it (images).
    expect(result).toMatchObject({ found: true, item: { hasImage: true } });
    expect(JSON.stringify(result)).not.toContain('imageUrl');
    expect(JSON.stringify(query(findMany).select)).not.toContain('"url":true');
  });

  it('hasImage solo cuenta fotos con URL http(s)', async () => {
    const { catalog, findMany } = service();
    findMany.mockResolvedValueOnce([row()]).mockResolvedValueOnce([]);
    await catalog.execute(
      'search_menu_items',
      '{"language":"es","query":"pollo","type":null}',
    );
    const select = query(findMany).select as {
      images: { where: unknown; take: number; select: unknown };
    };
    expect(select.images).toEqual({
      where: {
        OR: [
          { url: { startsWith: 'https://', mode: 'insensitive' } },
          { url: { startsWith: 'http://', mode: 'insensitive' } },
        ],
      },
      take: 1,
      select: { id: true },
    });
  });

  it('un producto sin precio se devuelve con precio null (no se inventa)', async () => {
    const { catalog } = service([row({ basePrice: null, variants: [] })]);
    await expect(
      catalog.execute(
        'search_menu_items',
        '{"language":"es","query":"pollo","type":null}',
      ),
    ).resolves.toMatchObject({ items: [{ price: null, variants: [] }] });
  });

  it('un nombre con varias coincidencias pide aclarar', async () => {
    const { catalog } = service([
      {
        ...row(),
        conditions: null,
        availabilityNote: null,
        faqs: [],
        schedules: [],
        images: [],
        eventDetail: null,
      },
      {
        ...row({ id: '22222222-2222-4222-8222-222222222222' }),
        conditions: null,
        availabilityNote: null,
        faqs: [],
        schedules: [],
        images: [],
        eventDetail: null,
      },
    ]);
    await expect(
      catalog.execute(
        'get_menu_item_details',
        '{"language":"es","itemId":null,"name":"Pollo a la brasa"}',
      ),
    ).resolves.toMatchObject({ found: false, ambiguous: [{}, {}] });
  });

  it('el filtro visible excluye promociones vencidas y eventos pasados', () => {
    const now = new Date('2026-11-23T12:00:00Z');
    expect(JSON.stringify(visibleItemWhere(now))).toContain(
      '"validUntil":{"gte":"2026-11-23T12:00:00.000Z"}',
    );
    expect(JSON.stringify(visibleItemWhere(now))).toContain(
      '"endAt":{"gte":"2026-11-23T12:00:00.000Z"}',
    );
  });

  it('cada herramienta declara un esquema estricto sin propiedades extra', () => {
    for (const tool of MENU_TOOLS) {
      expect(tool).toMatchObject({ type: 'function', strict: true });
      expect(tool.parameters.additionalProperties).toBe(false);
      expect(tool.parameters.required.sort()).toEqual(
        Object.keys(tool.parameters.properties).sort(),
      );
    }
  });
});

describe('Samanta: fotos que propone una respuesta (catalogImages)', () => {
  const A = '11111111-1111-4111-8111-111111111111';
  const B = '22222222-2222-4222-8222-222222222222';
  const C = '33333333-3333-4333-8333-333333333333';
  const item = (id: string, url?: string) => ({
    id,
    nameEs: `Plato ${id.slice(0, 1)}`,
    nameEn: `Dish ${id.slice(0, 1)}`,
    images: url ? [{ url }] : [],
  });

  it('descarta ids inventados sin consultar la base', async () => {
    const { prisma, findMany } = fakePrisma();
    await expect(
      catalogImages(prisma as unknown as PrismaService, [
        '1 OR 1=1',
        'pollo',
        '',
      ]),
    ).resolves.toEqual([]);
    expect(findMany).not.toHaveBeenCalled();
  });

  it('solo elementos visibles, con foto, en el orden pedido y sin repetir', async () => {
    const { prisma, findMany } = fakePrisma([
      item(A, 'https://cdn.test/a.jpg'),
      // Visible but without a sendable photo: left out.
      item(B),
      item(C, 'http://localhost:3000/media/catalog/c.png'),
    ]);
    const now = new Date('2026-12-15T12:00:00Z');
    await expect(
      catalogImages(prisma as unknown as PrismaService, [C, A, B, A], now),
    ).resolves.toEqual([
      {
        itemId: C,
        name: 'Plato 3',
        url: 'http://localhost:3000/media/catalog/c.png',
      },
      { itemId: A, name: 'Plato 1', url: 'https://cdn.test/a.jpg' },
    ]);
    const { where, select } = query(findMany) as {
      where: { AND: unknown[] };
      select: { images: { orderBy: unknown; take: number } };
    };
    // The same visibility filter as the tools, and only the ids asked for.
    expect(where.AND[0]).toEqual(visibleItemWhere(now));
    expect(where.AND[1]).toEqual({ id: { in: [C, A, B] } });
    // The primary photo first, then the first by order.
    expect(select.images.orderBy).toEqual([
      { isPrimary: 'desc' },
      { displayOrder: 'asc' },
      { createdAt: 'asc' },
      { id: 'asc' },
    ]);
    expect(select.images.take).toBe(1);
  });

  it('el nombre sigue el idioma de la respuesta', async () => {
    const { prisma } = fakePrisma([item(A, 'https://cdn.test/a.jpg')]);
    await expect(
      catalogImages(prisma as unknown as PrismaService, [A], new Date(), 'en'),
    ).resolves.toEqual([
      { itemId: A, name: 'Dish 1', url: 'https://cdn.test/a.jpg' },
    ]);
  });
});
