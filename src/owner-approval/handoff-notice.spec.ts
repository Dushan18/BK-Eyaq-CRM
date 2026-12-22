import 'reflect-metadata';
import type { ConfigService } from '@nestjs/config';
import type { Prisma } from '../../generated/prisma/client';
import {
  storedTemplateParameters,
  templateFromStored,
} from '../messaging/channel-transport';
import type { OutboundMessagesService } from '../messaging/outbound-messages.service';
import {
  failureHandoffReason,
  HANDOFF_REASONS,
  replyHandoffReason,
} from '../samanta/handoff-reasons';
import { HandoffNoticeConfig, panelBaseUrl } from './handoff-notice.config';
import {
  handoffNoticeKey,
  handoffNoticeParameters,
  handoffNoticeText,
  HandoffNoticeService,
  templateParameter,
} from './handoff-notice.service';

jest.mock('../database/prisma.service', () => ({
  PrismaService: class PrismaService {},
}));

// Reads only these values: ConfigService would give priority to process.env.
const config = (values: Record<string, string> = {}) =>
  new HandoffNoticeConfig({
    get: (key: string) => values[key],
  } as unknown as ConfigService);
const CONVERSATION = '0f8fad5b-d9cb-469f-a165-70867728950e';

describe('Aviso al propietario por traspaso: configuración', () => {
  it('apagado por defecto, con la plantilla, el idioma, el tope y el panel por defecto', () => {
    expect(config()).toMatchObject({
      enabled: false,
      template: 'aviso_atencion_personal',
      language: 'es',
      dailyLimit: 30,
      panelUrl: 'https://panel.perucheck.cloud',
    });
  });
  it('lee los valores propios y quita la barra final del panel', () => {
    expect(
      config({
        HANDOFF_NOTIFY_ENABLED: 'true',
        HANDOFF_NOTIFY_TEMPLATE: 'aviso_x',
        HANDOFF_NOTIFY_TEMPLATE_LANGUAGE: 'es_PE',
        HANDOFF_NOTIFY_DAILY_LIMIT: '5',
        HANDOFF_NOTIFY_PANEL_URL: 'https://crm.example.com/',
      }),
    ).toMatchObject({
      enabled: true,
      template: 'aviso_x',
      language: 'es_PE',
      dailyLimit: 5,
      panelUrl: 'https://crm.example.com',
    });
  });
  it.each([
    [{ HANDOFF_NOTIFY_ENABLED: 'si' }, 'HANDOFF_NOTIFY_ENABLED'],
    [{ HANDOFF_NOTIFY_TEMPLATE: 'Aviso Atención' }, 'HANDOFF_NOTIFY_TEMPLATE'],
    [
      { HANDOFF_NOTIFY_TEMPLATE_LANGUAGE: 'español' },
      'HANDOFF_NOTIFY_TEMPLATE_LANGUAGE',
    ],
    [{ HANDOFF_NOTIFY_DAILY_LIMIT: '0' }, 'HANDOFF_NOTIFY_DAILY_LIMIT'],
    [{ HANDOFF_NOTIFY_DAILY_LIMIT: '1001' }, 'HANDOFF_NOTIFY_DAILY_LIMIT'],
    [{ HANDOFF_NOTIFY_PANEL_URL: 'panel' }, 'HANDOFF_NOTIFY_PANEL_URL'],
    [
      { HANDOFF_NOTIFY_PANEL_URL: 'https://panel.example.com/?a=1' },
      'HANDOFF_NOTIFY_PANEL_URL',
    ],
  ])('activado, rechaza %j', (values, message) => {
    expect(() => config({ HANDOFF_NOTIFY_ENABLED: 'true', ...values })).toThrow(
      message,
    );
  });
  it('apagado, no valida el resto', () => {
    expect(() =>
      config({
        HANDOFF_NOTIFY_TEMPLATE: 'Aviso Atención',
        HANDOFF_NOTIFY_DAILY_LIMIT: '0',
      }),
    ).not.toThrow();
  });
  it('panelBaseUrl solo acepta http(s) sin parámetros ni credenciales', () => {
    expect(panelBaseUrl('https://a.example.com/crm/')).toBe(
      'https://a.example.com/crm',
    );
    expect(panelBaseUrl('ftp://a.example.com')).toBeNull();
    expect(panelBaseUrl('https://u:p@a.example.com')).toBeNull();
    expect(panelBaseUrl('https://a.example.com/#x')).toBeNull();
  });
});

describe('Aviso al propietario por traspaso: parámetros y motivos', () => {
  it('limpia cada parámetro según las reglas de Meta', () => {
    expect(templateParameter('Hola\n\n\tqué     tal  ')).toBe('Hola qué tal');
    expect(templateParameter('a\u0000b\u001Fc')).toBe('a b c');
    expect(templateParameter('   ')).toBe('-');
    expect(templateParameter(null)).toBe('-');
    const long = templateParameter('x'.repeat(500), 200);
    expect(long).toHaveLength(200);
    expect(long.endsWith('…')).toBe(true);
  });
  it('el último mensaje: texto recortado a 200, o su tipo si no es texto', () => {
    const base = {
      customerName: '',
      channel: 'Instagram',
      reason: 'MISSING_INFORMATION' as const,
    };
    const [name, channel, reason, text] = handoffNoticeParameters({
      ...base,
      lastMessage: { type: 'TEXT', content: `${'a'.repeat(300)}\nfin` },
    });
    expect(name).toBe('sin nombre');
    expect(channel).toBe('Instagram');
    expect(reason).toBe('Samanta no tenía la información para responder');
    expect(text).toHaveLength(200);
    for (const [type, expected] of [
      ['IMAGE', '(imagen)'],
      ['FILE', '(archivo)'],
      ['OTHER', '(mensaje no compatible)'],
    ] as const)
      expect(
        handoffNoticeParameters({
          ...base,
          lastMessage: { type, content: 'pie de foto' },
        })[3],
      ).toBe(expected);
    expect(handoffNoticeParameters({ ...base, lastMessage: null })[3]).toBe(
      '(sin mensajes)',
    );
  });
  it('ningún parámetro lleva saltos de línea, tabulaciones ni 5 espacios seguidos', () => {
    for (const value of handoffNoticeParameters({
      customerName: 'Ana\n\tMaría      Pérez',
      channel: 'WhatsApp',
      reason: 'AUTO_REPLY_FAILED',
      lastMessage: { type: 'TEXT', content: 'uno\r\ndos\t\ttres      cuatro' },
    })) {
      expect(value).not.toMatch(/[\n\r\t]| {5}/);
      expect(value.trim()).not.toBe('');
    }
  });
  it('el texto libre lleva los mismos datos y el enlace a la conversación', () => {
    const text = handoffNoticeText(
      ['Rosa', 'Messenger', 'El cliente pidió hablar con una persona', 'Hola'],
      'https://panel.perucheck.cloud',
      CONVERSATION,
    );
    expect(text).toBe(
      'Cliente necesita atención\n\nEl cliente Rosa necesita que una persona lo atienda por Messenger. Samanta dejó de responder en esa conversación.\n\nMotivo: El cliente pidió hablar con una persona\nÚltimo mensaje del cliente: "Hola"\n\n' +
        `Abrir conversación: https://panel.perucheck.cloud/bandeja?c=${CONVERSATION}`,
    );
  });
  it('la clave depende de la conversación y del momento de la pausa', () => {
    const at = new Date('2026-12-21T15:00:00.000Z');
    const key = handoffNoticeKey(CONVERSATION, at);
    expect(key).toMatch(/^[a-zA-Z0-9_-]{16,80}$/);
    expect(key).toBe(`handoff-${CONVERSATION}-${at.getTime().toString(36)}`);
    expect(handoffNoticeKey(CONVERSATION, new Date(at.getTime() + 1))).not.toBe(
      key,
    );
  });
  it('mapea cada traspaso de la respuesta a un motivo de la lista cerrada', () => {
    expect(replyHandoffReason({ intent: 'HUMAN' })).toBe(
      'CUSTOMER_ASKED_PERSON',
    );
    expect(replyHandoffReason({ intent: 'CANCELLATION' })).toBe(
      'RESERVATION_CHANGE',
    );
    expect(replyHandoffReason({ intent: 'RESERVATION' })).toBe(
      'RESERVATION_HELP',
    );
    expect(replyHandoffReason({ intent: 'GENERAL' })).toBe(
      'MISSING_INFORMATION',
    );
    expect(replyHandoffReason({ intent: 'OTHER' })).toBe('MISSING_INFORMATION');
    expect(
      replyHandoffReason(
        { intent: 'GENERAL' },
        { code: 'ALREADY_DECIDED', handOff: true },
      ),
    ).toBe('CHANGE_TO_COORDINATE');
    expect(
      replyHandoffReason(
        { intent: 'RESERVATION' },
        { code: 'NO_PROPOSAL', handOff: true },
      ),
    ).toBe('RESERVATION_HELP');
  });
  it('mapea cada fallo de la respuesta automática a un motivo', () => {
    expect(failureHandoffReason('AUTO_DAILY_LIMIT')).toBe('DAILY_LIMIT');
    expect(failureHandoffReason('AUTO_CONVERSATION_LIMIT')).toBe(
      'CONVERSATION_LIMIT',
    );
    expect(failureHandoffReason('AUTO_SEND_REJECTED')).toBe('REPLY_NOT_SENT');
    for (const code of [
      'AI_TIMEOUT',
      'AI_UNAVAILABLE',
      'AI_GENERATION_EXPIRED',
      'AUTO_EXPIRED',
      'AUTO_INTERNAL_ERROR',
      'AI_CONTEXT_UNAVAILABLE',
    ])
      expect(failureHandoffReason(code)).toBe('AUTO_REPLY_FAILED');
  });
  it('cada motivo es una frase corta válida como parámetro', () => {
    for (const text of Object.values(HANDOFF_REASONS)) {
      expect(templateParameter(text)).toBe(text);
      expect(text.length).toBeLessThanOrEqual(100);
    }
  });
});

describe('Plantillas con botón URL guardadas en el mensaje', () => {
  it('el parámetro del botón va al final y se recupera igual', () => {
    const stored = storedTemplateParameters({
      name: 'aviso_atencion_personal',
      language: 'es',
      parameters: ['a', 'b'],
      urlButtonParameter: CONVERSATION,
    });
    expect(stored).toHaveLength(3);
    expect(templateFromStored(stored)).toEqual({
      parameters: ['a', 'b'],
      urlButtonParameter: CONVERSATION,
    });
  });
  it('sin botón, los parámetros quedan como siempre', () => {
    const template = { name: 'x', language: 'es', parameters: ['a', ' b '] };
    expect(storedTemplateParameters(template)).toEqual(['a', ' b ']);
    expect(templateFromStored(['a', ' b '])).toEqual({
      parameters: ['a', ' b '],
    });
  });
  it('un parámetro del cuerpo nunca se confunde con el botón', () => {
    const stored = storedTemplateParameters({
      name: 'x',
      language: 'es',
      parameters: ['\u001Furl-button:trampa'],
    });
    expect(templateFromStored(stored)).toEqual({
      parameters: ['url-button:trampa'],
    });
  });
});

describe('Aviso al propietario por traspaso: nunca rompe el traspaso', () => {
  const statements = (tx: { $executeRaw: jest.Mock }) =>
    tx.$executeRaw.mock.calls.map(([sql]) =>
      (sql as TemplateStringsArray).join(''),
    );
  const fakeTx = (overrides: Record<string, unknown> = {}) => ({
    $executeRaw: jest.fn().mockResolvedValue(0),
    conversation: {
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      findUnique: jest.fn().mockResolvedValue({
        channel: 'WHATSAPP',
        customer: {
          firstName: 'Rosa',
          lastName: null,
          whatsappProfileName: null,
          normalizedPhone: '+51987000222',
        },
      }),
    },
    restaurantConfig: {
      findUnique: jest
        .fn()
        .mockResolvedValue({ ownerWhatsappNumber: '+51987000111' }),
    },
    ...overrides,
  });
  const service = (enabled = true) => {
    const notice = config(enabled ? { HANDOFF_NOTIFY_ENABLED: 'true' } : {});
    const outbound = {
      canSendTemplates: jest.fn().mockReturnValue(false),
    } as unknown as OutboundMessagesService;
    return new HandoffNoticeService(notice, outbound);
  };
  const asTx = (tx: object) => tx as unknown as Prisma.TransactionClient;
  const at = new Date();

  it('apagado: no toca la base ni registra nada', async () => {
    const tx = fakeTx();
    await expect(
      service(false).notify(asTx(tx), CONVERSATION, at, 'DAILY_LIMIT'),
    ).resolves.toBeNull();
    expect(tx.$executeRaw).not.toHaveBeenCalled();
    expect(tx.conversation.findUnique).not.toHaveBeenCalled();
  });
  it('conversación ya pausada: no avisa otra vez', async () => {
    const tx = fakeTx();
    tx.conversation.updateMany.mockResolvedValue({ count: 0 });
    await expect(
      service().handOff(asTx(tx), CONVERSATION, 'CUSTOMER_ASKED_PERSON'),
    ).resolves.toBeNull();
    expect(tx.$executeRaw).not.toHaveBeenCalled();
  });
  it('sin número del dueño: lo omite y libera el punto de guardado', async () => {
    const tx = fakeTx({
      restaurantConfig: {
        findUnique: jest.fn().mockResolvedValue({ ownerWhatsappNumber: null }),
      },
    });
    await expect(
      service().notify(asTx(tx), CONVERSATION, at, 'CUSTOMER_ASKED_PERSON'),
    ).resolves.toEqual({ skipped: 'OWNER_NOT_CONFIGURED' });
    expect(statements(tx)).toEqual([
      'SAVEPOINT handoff_notice',
      'RELEASE SAVEPOINT handoff_notice',
    ]);
  });
  it('número del dueño inválido, conversación del dueño o WhatsApp apagado: lo omite', async () => {
    const invalid = fakeTx({
      restaurantConfig: {
        findUnique: jest.fn().mockResolvedValue({ ownerWhatsappNumber: '123' }),
      },
    });
    await expect(
      service().notify(asTx(invalid), CONVERSATION, at, 'DAILY_LIMIT'),
    ).resolves.toEqual({ skipped: 'OWNER_NUMBER_INVALID' });
    const own = fakeTx();
    own.conversation.findUnique.mockResolvedValue({
      channel: 'WHATSAPP',
      customer: { normalizedPhone: '+51987000111' },
    });
    await expect(
      service().notify(asTx(own), CONVERSATION, at, 'DAILY_LIMIT'),
    ).resolves.toEqual({ skipped: 'OWNER_CONVERSATION' });
    await expect(
      service().notify(asTx(fakeTx()), CONVERSATION, at, 'DAILY_LIMIT'),
    ).resolves.toEqual({ skipped: 'WHATSAPP_DISABLED' });
  });
  it('un error de base de datos se deshace hasta el punto de guardado y el traspaso sigue', async () => {
    const tx = fakeTx();
    tx.conversation.findUnique.mockRejectedValue(new Error('boom'));
    await expect(
      service().notify(asTx(tx), CONVERSATION, at, 'AUTO_REPLY_FAILED'),
    ).resolves.toEqual({ skipped: 'ERROR' });
    expect(statements(tx)).toEqual([
      'SAVEPOINT handoff_notice',
      'ROLLBACK TO SAVEPOINT handoff_notice',
    ]);
  });
  it('un conflicto de serialización se propaga: se reintenta toda la transacción', async () => {
    const tx = fakeTx();
    tx.conversation.findUnique.mockRejectedValue({ code: '40001' });
    await expect(
      service().notify(asTx(tx), CONVERSATION, at, 'AUTO_REPLY_FAILED'),
    ).rejects.toEqual({ code: '40001' });
    expect(statements(tx).at(-1)).toBe('ROLLBACK TO SAVEPOINT handoff_notice');
  });
});
