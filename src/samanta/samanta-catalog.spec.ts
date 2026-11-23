import { Logger } from '@nestjs/common';
import type { PrismaService } from '../database/prisma.service';
import {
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
        images: [{ url: 'http://inseguro.test/foto.jpg' }],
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
    // Only https images are shared.
    expect(result).toMatchObject({ found: true, item: { imageUrl: null } });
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
