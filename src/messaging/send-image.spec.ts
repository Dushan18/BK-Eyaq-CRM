import 'reflect-metadata';
import { ConfigService } from '@nestjs/config';
import { InstagramAdapter } from '../instagram/instagram.adapter';
import { InstagramConfig } from '../instagram/instagram.config';
import { MessengerAdapter } from '../messenger/messenger.adapter';
import { MessengerConfig } from '../messenger/messenger.config';
import { WhatsAppAdapter } from '../whatsapp/whatsapp.adapter';
import { WhatsAppConfig } from '../whatsapp/whatsapp.config';
import { ChannelSendError } from './channel-transport';

// Catalogue photos by link on the three Meta channels. fetch is a test double: nothing
// reaches Meta.
const common = {
  MESSAGING_ENABLED: 'true',
  REDIS_URL: 'redis://localhost:6379',
  META_APP_SECRET: 'fake-secret',
};
const whatsapp = () =>
  new WhatsAppAdapter(
    new WhatsAppConfig(
      new ConfigService({
        ...common,
        WHATSAPP_ENABLED: 'true',
        WHATSAPP_ACCESS_TOKEN: 'fake-access',
        WHATSAPP_VERIFY_TOKEN: 'fake-verify',
        WHATSAPP_PHONE_NUMBER_ID: '123',
        WHATSAPP_BUSINESS_ACCOUNT_ID: '456',
        WHATSAPP_API_VERSION: 'v25.0',
      }),
    ),
  );
const messenger = () =>
  new MessengerAdapter(
    new MessengerConfig(
      new ConfigService({
        ...common,
        MESSENGER_ENABLED: 'true',
        MESSENGER_PAGE_ID: '123',
        MESSENGER_PAGE_ACCESS_TOKEN: 'fake-access',
        MESSENGER_VERIFY_TOKEN: 'fake-verify',
        MESSENGER_API_VERSION: 'v26.0',
      }),
    ),
  );
const instagram = () =>
  new InstagramAdapter(
    new InstagramConfig(
      new ConfigService({
        ...common,
        INSTAGRAM_ENABLED: 'true',
        INSTAGRAM_ACCOUNT_ID: '123',
        INSTAGRAM_VERIFY_TOKEN: 'fake-verify',
        INSTAGRAM_ACCESS_TOKEN: 'fake-access',
        INSTAGRAM_API_VERSION: 'v26.0',
      }),
    ),
  );
const photo = 'https://api.example.com/media/catalog/foto.jpg';
const json = (body: unknown, status = 200, headers: HeadersInit = {}) =>
  Promise.resolve(
    new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json', ...headers },
    }),
  );
const sentBody = (fetcher: jest.SpyInstance) =>
  JSON.parse(
    (fetcher.mock.calls[0] as [string, RequestInit])[1].body as string,
  ) as Record<string, unknown>;
const psid = { recipientPhone: null, recipientExternalId: '456' };

describe('Envío de fotos por enlace (Meta simulado)', () => {
  afterEach(() => jest.restoreAllMocks());

  it('WhatsApp: type image con link y caption', async () => {
    const fetcher = jest
      .spyOn(globalThis, 'fetch')
      .mockImplementation(() => json({ messages: [{ id: 'wamid.img' }] }));
    await expect(
      whatsapp().sendImage(
        { recipientPhone: '+51987654321', recipientExternalId: null },
        { url: photo, caption: 'Lomo saltado' },
      ),
    ).resolves.toBe('wamid.img');
    expect(fetcher.mock.calls[0][0]).toBe(
      'https://graph.facebook.com/v25.0/123/messages',
    );
    expect(sentBody(fetcher)).toEqual({
      messaging_product: 'whatsapp',
      to: '51987654321',
      type: 'image',
      image: { link: photo, caption: 'Lomo saltado' },
    });
  });

  it('WhatsApp: sin pie de foto no envía caption', async () => {
    const fetcher = jest
      .spyOn(globalThis, 'fetch')
      .mockImplementation(() => json({ messages: [{ id: 'wamid.img' }] }));
    await whatsapp().sendImage(
      { recipientPhone: '+51987654321', recipientExternalId: null },
      { url: photo, caption: null },
    );
    expect(sentBody(fetcher).image).toEqual({ link: photo });
  });

  it('Messenger: adjunto image reutilizable y sin pie de foto', async () => {
    const fetcher = jest
      .spyOn(globalThis, 'fetch')
      .mockImplementation(() =>
        json({ recipient_id: '456', message_id: 'm_img' }),
      );
    await expect(
      messenger().sendImage(psid, { url: photo, caption: 'Lomo saltado' }),
    ).resolves.toBe('m_img');
    expect(sentBody(fetcher)).toEqual({
      recipient: { id: '456' },
      messaging_type: 'RESPONSE',
      message: {
        attachment: {
          type: 'image',
          payload: { url: photo, is_reusable: true },
        },
      },
    });
  });

  it('Instagram: adjunto image reutilizable y sin pie de foto', async () => {
    const fetcher = jest
      .spyOn(globalThis, 'fetch')
      .mockImplementation(() =>
        json({ recipient_id: '456', message_id: 'ig_img' }),
      );
    await expect(
      instagram().sendImage(psid, { url: photo, caption: 'Lomo saltado' }),
    ).resolves.toBe('ig_img');
    expect(fetcher.mock.calls[0][0]).toBe(
      'https://graph.facebook.com/v26.0/123/messages',
    );
    expect(sentBody(fetcher)).toEqual({
      recipient: { id: '456' },
      message: {
        attachment: {
          type: 'image',
          payload: { url: photo, is_reusable: true },
        },
      },
    });
  });

  it.each([
    [
      'WhatsApp',
      () => whatsapp(),
      { recipientPhone: '+51987654321', recipientExternalId: null },
    ],
    ['Messenger', () => messenger(), psid],
    ['Instagram', () => instagram(), psid],
  ] as const)(
    '%s: una URL que no es http(s) falla sin llamar a Meta',
    async (_, adapter, to) => {
      const fetcher = jest.spyOn(globalThis, 'fetch');
      await expect(
        adapter().sendImage(to, { url: 'file:///etc/passwd' }),
      ).rejects.toMatchObject({ outcome: 'failed' });
      expect(fetcher).not.toHaveBeenCalled();
    },
  );

  it.each([
    [
      'WhatsApp',
      () => whatsapp(),
      { recipientPhone: '+51987654321', recipientExternalId: null },
    ],
    ['Messenger', () => messenger(), psid],
    ['Instagram', () => instagram(), psid],
  ] as const)(
    '%s: mismos resultados que el texto (429 reintenta, 5xx incierto, 400 rechazado)',
    async (_, adapter, to) => {
      const send = () => adapter().sendImage(to, { url: photo });
      jest
        .spyOn(globalThis, 'fetch')
        .mockImplementationOnce(() =>
          json({ error: { code: 4 } }, 429, { 'retry-after': '3' }),
        )
        .mockImplementationOnce(() => json({ error: { code: 2 } }, 503))
        .mockImplementationOnce(() => json({ error: { code: 100 } }, 400))
        .mockImplementationOnce(() => Promise.reject(new Error('reset')));
      const retry = await send().catch((error: unknown) => error);
      expect(retry).toBeInstanceOf(ChannelSendError);
      expect(retry).toMatchObject({ outcome: 'retry', retryAfterMs: 3000 });
      // A photo Meta may already have delivered is never sent again.
      await expect(send()).rejects.toMatchObject({ outcome: 'unknown' });
      await expect(send()).rejects.toMatchObject({ outcome: 'failed' });
      await expect(send()).rejects.toMatchObject({ outcome: 'unknown' });
    },
  );
});
