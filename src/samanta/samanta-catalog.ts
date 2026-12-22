import { Injectable, Logger } from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { Prisma } from '../../generated/prisma/client';
import type {
  CommercialItemType,
  DayOfWeek,
} from '../../generated/prisma/enums';
import { normalizeCommercialName } from '../commercial/commercial.utils';
import { PrismaService } from '../database/prisma.service';

// What a customer may be offered: active, approved, in an active category, and not an
// expired promotion or a past event. Samanta's tools, her context and the reservation
// service all read the catalogue through this filter.
export function visibleItemWhere(now: Date): Prisma.CommercialItemWhereInput {
  return {
    isActive: true,
    approvalStatus: 'APPROVED',
    category: { isActive: true },
    AND: [
      {
        OR: [
          { promotionDetail: { is: null } },
          {
            promotionDetail: {
              is: { OR: [{ validUntil: null }, { validUntil: { gte: now } }] },
            },
          },
        ],
      },
      {
        OR: [
          { eventDetail: { is: null } },
          {
            eventDetail: {
              is: { OR: [{ endAt: null }, { endAt: { gte: now } }] },
            },
          },
        ],
      },
    ],
  };
}

type Language = 'es' | 'en';
type Args = Record<string, unknown>;
const ITEM_TYPES: readonly CommercialItemType[] = [
  'DISH',
  'BEVERAGE',
  'SERVICE',
  'PROMOTION',
  'EVENT',
];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// A photo Meta can download: stored by URL (validated http/https) or uploaded to /media.
const sendableImageWhere = {
  OR: [
    { url: { startsWith: 'https://', mode: 'insensitive' } },
    { url: { startsWith: 'http://', mode: 'insensitive' } },
  ],
} satisfies Prisma.CommercialItemImageWhereInput;
const PAGE_SIZE = 15;
const SEARCH_LIMIT = 8;
const SEARCH_POOL = 40;
const MAX_PAGES = 20;
// Each tool result goes back to OpenAI: bounded so a large catalogue cannot inflate
// the bill or the context.
export const TOOL_OUTPUT_LIMIT = 8000;
const STOPWORDS = new Set(
  'para con los las del que una uno unos unas tienen tiene hay cuanto cuanta cuesta cuestan precio precios carta menu the and with have how much price'.split(
    ' ',
  ),
);
const WEEKDAYS: Record<string, DayOfWeek> = {
  monday: 'MONDAY',
  tuesday: 'TUESDAY',
  wednesday: 'WEDNESDAY',
  thursday: 'THURSDAY',
  friday: 'FRIDAY',
  saturday: 'SATURDAY',
  sunday: 'SUNDAY',
};

const nullable = (type: string) => ({ type: [type, 'null'] });
const language = { type: 'string', enum: ['es', 'en'] };
const fn = (
  name: string,
  description: string,
  properties: Record<string, unknown>,
) => ({
  type: 'function' as const,
  name,
  description,
  strict: true,
  parameters: {
    type: 'object',
    additionalProperties: false,
    required: Object.keys(properties),
    properties,
  },
});
// The only things the model can ask for: fixed, read-only lookups whose arguments the
// backend validates. No free-form queries.
export const MENU_TOOLS = [
  fn(
    'get_menu_categories',
    'Categorías de la carta visibles para el cliente, con cuántos elementos tiene cada una.',
    { language },
  ),
  fn(
    'get_restaurant_menu',
    'Elementos de la carta (platos, bebidas, servicios, promociones, eventos) con precio y variantes, de una categoría o de toda la carta, por páginas de 15.',
    {
      language,
      category: {
        ...nullable('string'),
        description: 'Nombre de una categoría, o null para toda la carta',
      },
      page: { type: 'integer', description: 'Página, desde 1' },
    },
  ),
  fn(
    'search_menu_items',
    'Busca en la carta por nombre, descripción o categoría, también con palabras parciales.',
    {
      language,
      query: {
        type: 'string',
        description: 'Palabras clave del cliente, p. ej. "pollo brasa"',
      },
      type: {
        type: ['string', 'null'],
        enum: [...ITEM_TYPES, null],
        description: 'Filtra por tipo, o null',
      },
    },
  ),
  fn(
    'get_menu_item_details',
    'Detalle de un elemento de la carta: descripción, precio, variantes, condiciones, horarios, preguntas frecuentes y si tiene foto (hasImage).',
    {
      language,
      itemId: {
        ...nullable('string'),
        description: 'id devuelto por otra herramienta, o null',
      },
      name: {
        ...nullable('string'),
        description: 'Nombre exacto si no tienes el id, o null',
      },
    },
  ),
  fn(
    'get_active_promotions',
    'Promociones vigentes ahora según sus fechas, con su precio promocional y si aplican hoy.',
    { language },
  ),
];
export type MenuToolName = (typeof MENU_TOOLS)[number]['name'];

const clip = (value: string | null | undefined, max: number) =>
  value ? (value.length > max ? `${value.slice(0, max - 1)}…` : value) : null;
const money = (value: Prisma.Decimal | null | undefined) =>
  value === null || value === undefined ? null : value.toFixed(2);
const pick = (lang: Language, es: string | null, en: string | null) =>
  lang === 'en' ? (en ?? es) : (es ?? en);
// Keeps the result under TOOL_OUTPUT_LIMIT by dropping the tail of its list.
function bounded<T extends Record<string, unknown>>(result: T, list: keyof T) {
  const out = { ...result };
  let items = out[list] as unknown[];
  while (
    Buffer.byteLength(JSON.stringify(out), 'utf8') > TOOL_OUTPUT_LIMIT &&
    items.length
  ) {
    items = items.slice(0, -1);
    out[list] = items as T[keyof T];
    (out as Record<string, unknown>).truncated = true;
  }
  return out;
}

const summarySelect = {
  id: true,
  type: true,
  nameEs: true,
  nameEn: true,
  descriptionEs: true,
  descriptionEn: true,
  basePrice: true,
  displayOrder: true,
  category: { select: { nameEs: true, nameEn: true } },
  variants: {
    where: { isActive: true },
    take: 6,
    orderBy: [{ displayOrder: 'asc' }, { id: 'asc' }],
    select: { nameEs: true, nameEn: true, price: true },
  },
  promotionDetail: {
    select: { validFrom: true, validUntil: true, promotionalPrice: true },
  },
  // Only whether a photo exists (hasImage): URLs never go to the model; it names the item
  // in `images` and the backend sends the photo.
  images: { where: sendableImageWhere, take: 1, select: { id: true } },
} satisfies Prisma.CommercialItemSelect;
type SummaryRow = Prisma.CommercialItemGetPayload<{
  select: typeof summarySelect;
}>;

export interface CatalogImage {
  itemId: string;
  name: string;
  url: string;
}
// The photos of these items that can be sent to a customer, in the order asked: only items
// visible now (visibleItemWhere), each with its primary photo or else its first one with
// an http(s) URL. Anything else (made-up ids, hidden items, no photo) is left out.
export async function catalogImages(
  client: Prisma.TransactionClient,
  ids: readonly string[],
  now = new Date(),
  lang: Language = 'es',
): Promise<CatalogImage[]> {
  const wanted = [...new Set(ids)].filter((id) => UUID.test(id));
  if (!wanted.length) return [];
  const rows = await client.commercialItem.findMany({
    where: { AND: [visibleItemWhere(now), { id: { in: wanted } }] },
    select: {
      id: true,
      nameEs: true,
      nameEn: true,
      images: {
        where: sendableImageWhere,
        orderBy: [
          { isPrimary: 'desc' },
          { displayOrder: 'asc' },
          { createdAt: 'asc' },
          { id: 'asc' },
        ],
        take: 1,
        select: { url: true },
      },
    },
  });
  const byId = new Map(rows.map((row) => [row.id, row]));
  return wanted.flatMap((id) => {
    const row = byId.get(id);
    const url = row?.images[0]?.url;
    return row && url
      ? [{ itemId: id, name: pick(lang, row.nameEs, row.nameEn) ?? '', url }]
      : [];
  });
}

@Injectable()
export class SamantaCatalogService {
  private readonly logger = new Logger(SamantaCatalogService.name);
  constructor(private readonly prisma: PrismaService) {}

  // Runs one tool call. Never throws: a bad argument or a database error becomes an
  // error result the model can explain, and the reply goes on.
  async execute(name: string, rawArguments: string): Promise<unknown> {
    let args: Args;
    try {
      const parsed: unknown = JSON.parse(rawArguments);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
        return { error: 'INVALID_ARGUMENTS' };
      args = parsed as Args;
    } catch {
      return { error: 'INVALID_ARGUMENTS' };
    }
    const tool = MENU_TOOLS.find((candidate) => candidate.name === name);
    if (!tool) return { error: 'UNKNOWN_TOOL' };
    const expected = Object.keys(tool.parameters.properties).sort().join(',');
    if (Object.keys(args).sort().join(',') !== expected)
      return { error: 'INVALID_ARGUMENTS' };
    const lang = args.language;
    if (lang !== 'es' && lang !== 'en') return { error: 'INVALID_ARGUMENTS' };
    try {
      switch (name) {
        case 'get_menu_categories':
          return await this.categories(lang);
        case 'get_restaurant_menu': {
          const { category, page } = args;
          if (
            !(category === null || this.text(category, 1, 150)) ||
            !Number.isSafeInteger(page) ||
            (page as number) < 1 ||
            (page as number) > MAX_PAGES
          )
            return { error: 'INVALID_ARGUMENTS' };
          return await this.menu(
            lang,
            category as string | null,
            page as number,
          );
        }
        case 'search_menu_items': {
          const { query, type } = args;
          if (
            !this.text(query, 2, 120) ||
            !(type === null || ITEM_TYPES.includes(type as CommercialItemType))
          )
            return { error: 'INVALID_ARGUMENTS' };
          return await this.search(
            lang,
            query as string,
            type as CommercialItemType | null,
          );
        }
        case 'get_menu_item_details': {
          const { itemId, name: itemName } = args;
          const byId = typeof itemId === 'string' && UUID.test(itemId);
          if (
            !(itemId === null || byId) ||
            !(itemName === null || this.text(itemName, 1, 200)) ||
            (!byId && itemName === null)
          )
            return { error: 'INVALID_ARGUMENTS' };
          return await this.details(
            lang,
            byId ? itemId : null,
            itemName as string | null,
          );
        }
        case 'get_active_promotions':
          return await this.promotions(lang);
      }
    } catch {
      // The query or the database failed: no detail (it may echo data) in the log.
      this.logger.warn(
        JSON.stringify({ code: 'SAMANTA_TOOL_FAILED', tool: name }),
      );
      return { error: 'CATALOG_UNAVAILABLE' };
    }
  }

  private text(value: unknown, min: number, max: number) {
    return (
      typeof value === 'string' &&
      value.trim().length >= min &&
      value.length <= max &&
      // eslint-disable-next-line no-control-regex
      !/[\u0000-\u001f\u007f]/.test(value)
    );
  }

  private async restaurant() {
    return this.prisma.restaurantConfig.findUnique({
      where: { scope: 'GLOBAL' },
      select: { currency: true, timeZone: true },
    });
  }

  private summary(lang: Language, row: SummaryRow) {
    return {
      id: row.id,
      name: pick(lang, row.nameEs, row.nameEn),
      type: row.type,
      category: pick(lang, row.category.nameEs, row.category.nameEn),
      description: clip(pick(lang, row.descriptionEs, row.descriptionEn), 160),
      price: money(row.basePrice),
      promotionalPrice: money(row.promotionDetail?.promotionalPrice),
      variants: row.variants.map((variant) => ({
        name: pick(lang, variant.nameEs, variant.nameEn),
        price: money(variant.price),
      })),
      hasImage: row.images.length > 0,
    };
  }

  async categories(lang: Language) {
    const now = new Date();
    const [restaurant, categories] = await Promise.all([
      this.restaurant(),
      this.prisma.commercialCategory.findMany({
        where: { isActive: true, items: { some: visibleItemWhere(now) } },
        orderBy: [{ displayOrder: 'asc' }, { id: 'asc' }],
        take: 50,
        select: {
          nameEs: true,
          nameEn: true,
          descriptionEs: true,
          descriptionEn: true,
          _count: { select: { items: { where: visibleItemWhere(now) } } },
        },
      }),
    ]);
    return bounded(
      {
        currency: restaurant?.currency ?? null,
        categories: categories.map((category) => ({
          name: pick(lang, category.nameEs, category.nameEn),
          description: clip(
            pick(lang, category.descriptionEs, category.descriptionEn),
            160,
          ),
          items: category._count.items,
        })),
      },
      'categories',
    );
  }

  private categoryWhere(category: string): Prisma.CommercialItemWhereInput {
    const folded = normalizeCommercialName(category);
    return {
      category: {
        OR: [
          { normalizedNameEs: { contains: folded } },
          { normalizedNameEn: { contains: folded } },
          { nameEs: { contains: category.trim(), mode: 'insensitive' } },
          { nameEn: { contains: category.trim(), mode: 'insensitive' } },
        ],
      },
    };
  }

  async menu(lang: Language, category: string | null, page: number) {
    const now = new Date();
    const where: Prisma.CommercialItemWhereInput = {
      AND: [
        visibleItemWhere(now),
        ...(category ? [this.categoryWhere(category)] : []),
      ],
    };
    const [restaurant, total, rows] = await Promise.all([
      this.restaurant(),
      this.prisma.commercialItem.count({ where }),
      this.prisma.commercialItem.findMany({
        where,
        orderBy: [
          { category: { displayOrder: 'asc' } },
          { displayOrder: 'asc' },
          { id: 'asc' },
        ],
        skip: (page - 1) * PAGE_SIZE,
        take: PAGE_SIZE,
        select: summarySelect,
      }),
    ]);
    return bounded(
      {
        currency: restaurant?.currency ?? null,
        category,
        page,
        total,
        hasMore: page * PAGE_SIZE < total,
        items: rows.map((row) => this.summary(lang, row)),
      },
      'items',
    );
  }

  async search(lang: Language, query: string, type: CommercialItemType | null) {
    const now = new Date();
    const words = [
      ...new Set(
        normalizeCommercialName(query)
          .split(/[^\p{L}\p{N}]+/u)
          .filter((word) => word.length >= 3 && !STOPWORDS.has(word)),
      ),
    ].slice(0, 5);
    const restaurant = await this.restaurant();
    if (!words.length)
      return { currency: restaurant?.currency ?? null, query, items: [] };
    const matches = (word: string): Prisma.CommercialItemWhereInput => ({
      OR: [
        { normalizedName: { contains: word } },
        { nameEs: { contains: word, mode: 'insensitive' } },
        { nameEn: { contains: word, mode: 'insensitive' } },
        { descriptionEs: { contains: word, mode: 'insensitive' } },
        { descriptionEn: { contains: word, mode: 'insensitive' } },
        { category: { normalizedNameEs: { contains: word } } },
        { category: { normalizedNameEn: { contains: word } } },
      ],
    });
    const find = (condition: Prisma.CommercialItemWhereInput, take: number) =>
      this.prisma.commercialItem.findMany({
        where: {
          AND: [visibleItemWhere(now), ...(type ? [{ type }] : []), condition],
        },
        orderBy: [{ displayOrder: 'asc' }, { id: 'asc' }],
        take,
        select: summarySelect,
      });
    // Items with every word first ("pollo brasa"); then, if few, items with any of them.
    const all = await find({ AND: words.map(matches) }, SEARCH_POOL);
    const rows =
      all.length >= SEARCH_LIMIT || words.length === 1
        ? all
        : [
            ...all,
            ...(await find(
              {
                AND: [
                  { OR: words.map(matches) },
                  { id: { notIn: all.map((row) => row.id) } },
                ],
              },
              SEARCH_POOL,
            )),
          ];
    // Best matches first: words found in the name count most, then the category, then
    // the description.
    const score = (row: SummaryRow) => {
      const name = normalizeCommercialName(
        `${row.nameEs ?? ''} ${row.nameEn ?? ''}`,
      );
      const category = normalizeCommercialName(
        `${row.category.nameEs ?? ''} ${row.category.nameEn ?? ''}`,
      );
      const description = normalizeCommercialName(
        `${row.descriptionEs ?? ''} ${row.descriptionEn ?? ''}`,
      );
      return words.reduce(
        (total, word) =>
          total +
          (name.includes(word) ? 4 : 0) +
          (category.includes(word) ? 2 : 0) +
          (description.includes(word) ? 1 : 0),
        0,
      );
    };
    const ranked = rows
      .map((row) => ({ row, score: score(row) }))
      .sort((a, b) => b.score - a.score)
      .slice(0, SEARCH_LIMIT);
    return bounded(
      {
        currency: restaurant?.currency ?? null,
        query,
        items: ranked.map(({ row }) => this.summary(lang, row)),
      },
      'items',
    );
  }

  async details(lang: Language, itemId: string | null, name: string | null) {
    const now = new Date();
    const where: Prisma.CommercialItemWhereInput = {
      AND: [
        visibleItemWhere(now),
        itemId
          ? { id: itemId }
          : {
              OR: [
                { nameEs: { equals: name!.trim(), mode: 'insensitive' } },
                { nameEn: { equals: name!.trim(), mode: 'insensitive' } },
                { normalizedName: normalizeCommercialName(name!) },
              ],
            },
      ],
    };
    const [restaurant, rows] = await Promise.all([
      this.restaurant(),
      this.prisma.commercialItem.findMany({
        where,
        orderBy: [{ displayOrder: 'asc' }, { id: 'asc' }],
        take: 3,
        select: {
          ...summarySelect,
          conditions: true,
          availabilityNote: true,
          variants: {
            where: { isActive: true },
            take: 10,
            orderBy: [{ displayOrder: 'asc' }, { id: 'asc' }],
            select: {
              nameEs: true,
              nameEn: true,
              descriptionEs: true,
              descriptionEn: true,
              price: true,
            },
          },
          faqs: {
            take: 8,
            orderBy: [{ displayOrder: 'asc' }, { id: 'asc' }],
            select: {
              questionEs: true,
              questionEn: true,
              answerEs: true,
              answerEn: true,
            },
          },
          schedules: {
            orderBy: { dayOfWeek: 'asc' },
            select: {
              dayOfWeek: true,
              isAvailable: true,
              startTime: true,
              endTime: true,
            },
          },
          eventDetail: { select: { startAt: true, endAt: true } },
        },
      }),
    ]);
    const currency = restaurant?.currency ?? null;
    if (!rows.length) return { currency, found: false };
    if (rows.length > 1 && !itemId)
      return {
        currency,
        found: false,
        ambiguous: rows.map((row) => this.summary(lang, row)),
      };
    const row = rows[0];
    return bounded(
      {
        currency,
        found: true,
        item: {
          ...this.summary(lang, row),
          description: clip(
            pick(lang, row.descriptionEs, row.descriptionEn),
            600,
          ),
          conditions: clip(row.conditions, 400),
          availabilityNote: clip(row.availabilityNote, 300),
          promotion: row.promotionDetail
            ? {
                validFrom: row.promotionDetail.validFrom?.toISOString() ?? null,
                validUntil:
                  row.promotionDetail.validUntil?.toISOString() ?? null,
                promotionalPrice: money(row.promotionDetail.promotionalPrice),
              }
            : null,
          event: row.eventDetail
            ? {
                startAt: row.eventDetail.startAt?.toISOString() ?? null,
                endAt: row.eventDetail.endAt?.toISOString() ?? null,
              }
            : null,
          schedules: row.schedules,
          variants: row.variants.map((variant) => ({
            name: pick(lang, variant.nameEs, variant.nameEn),
            description: clip(
              pick(lang, variant.descriptionEs, variant.descriptionEn),
              200,
            ),
            price: money(variant.price),
          })),
        },
        faqs: row.faqs.map((faq) => ({
          question: pick(lang, faq.questionEs, faq.questionEn),
          answer: clip(pick(lang, faq.answerEs, faq.answerEn), 400),
        })),
      },
      'faqs',
    );
  }

  async promotions(lang: Language) {
    const now = new Date();
    const restaurant = await this.restaurant();
    const timeZone = restaurant?.timeZone ?? 'America/Lima';
    const parts = Object.fromEntries(
      new Intl.DateTimeFormat('en-US', {
        timeZone,
        weekday: 'long',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      })
        .formatToParts(now)
        .map((part) => [part.type, part.value]),
    );
    const today = WEEKDAYS[parts.weekday.toLowerCase()];
    const rows = await this.prisma.commercialItem.findMany({
      where: {
        AND: [
          visibleItemWhere(now),
          {
            OR: [{ type: 'PROMOTION' }, { promotionDetail: { isNot: null } }],
          },
          {
            OR: [
              { promotionDetail: { is: null } },
              {
                promotionDetail: {
                  is: {
                    OR: [{ validFrom: null }, { validFrom: { lte: now } }],
                  },
                },
              },
            ],
          },
        ],
      },
      orderBy: [{ displayOrder: 'asc' }, { id: 'asc' }],
      take: 20,
      select: {
        ...summarySelect,
        conditions: true,
        schedules: {
          select: {
            dayOfWeek: true,
            isAvailable: true,
            startTime: true,
            endTime: true,
          },
        },
      },
    });
    return bounded(
      {
        currency: restaurant?.currency ?? null,
        today: {
          weekday: today,
          time: `${parts.hour}:${parts.minute}`,
          timeZone,
        },
        promotions: rows.map((row) => {
          const slot = row.schedules.find((s) => s.dayOfWeek === today);
          return {
            ...this.summary(lang, row),
            conditions: clip(row.conditions, 300),
            validUntil: row.promotionDetail?.validUntil?.toISOString() ?? null,
            // null: the item has no schedule, so the CRM cannot tell.
            availableToday: row.schedules.length
              ? Boolean(slot?.isAvailable)
              : null,
            todayHours:
              slot?.isAvailable && slot.startTime && slot.endTime
                ? `${slot.startTime}-${slot.endTime}`
                : null,
          };
        }),
      },
      'promotions',
    );
  }
}

// Changes whenever anything Samanta could quote changes: a draft written before a
// price change goes STALE instead of being sent.
export async function catalogueVersion(tx: Prisma.TransactionClient) {
  const rows = await tx.commercialItem.findMany({
    where: visibleItemWhere(new Date()),
    orderBy: { id: 'asc' },
    select: {
      id: true,
      updatedAt: true,
      category: { select: { id: true, updatedAt: true } },
      variants: { select: { id: true, updatedAt: true, isActive: true } },
      faqs: { select: { id: true, updatedAt: true } },
      images: { select: { id: true, url: true } },
      schedules: {
        select: {
          dayOfWeek: true,
          isAvailable: true,
          startTime: true,
          endTime: true,
        },
      },
      promotionDetail: { select: { updatedAt: true } },
      eventDetail: { select: { updatedAt: true } },
    },
  });
  return createHash('sha256').update(JSON.stringify(rows)).digest('hex');
}
