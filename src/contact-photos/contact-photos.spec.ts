import { ConfigService } from '@nestjs/config';
import { ContactPhotosConfig } from './contact-photos.config';
import { classifyProfileResponse, photoExpiry } from './meta-profile.client';

const now = new Date('2026-11-11T12:00:00Z');
const hex = (date: Date) => Math.floor(date.getTime() / 1000).toString(16);
const cdn = (host: string, expires?: Date) =>
  `https://${host}/v/t51/123_n.jpg?stp=dst-jpg${expires ? `&oe=${hex(expires)}` : ''}`;
const env = (values: Record<string, string>) =>
  ({ get: (key: string) => values[key] }) as unknown as ConfigService;

describe('Fotos de perfil: respuesta de Meta', () => {
  it('Instagram con foto: URL firmada del CDN y su caducidad (oe)', () => {
    const expires = new Date('2026-11-16T13:09:51Z');
    const result = classifyProfileResponse(
      200,
      { id: '1784', profile_pic: cdn('scontent.cdninstagram.com', expires) },
      '1784',
      now,
    );
    expect(result).toEqual({
      kind: 'photo',
      url: cdn('scontent.cdninstagram.com', expires),
      expiresAt: expires,
    });
  });

  it('Messenger con foto (fbcdn) y sin oe: caduca en 24 h', () => {
    const result = classifyProfileResponse(
      200,
      { id: '2468', profile_pic: cdn('platform-lookaside.fbsbx.com') },
      '2468',
      now,
    );
    expect(result).toMatchObject({
      kind: 'photo',
      expiresAt: new Date(now.getTime() + 24 * 3600 * 1000),
    });
  });

  it.each([
    [{ id: '1784' }],
    [{ id: '1784', profile_pic: null }],
    [{ id: '1784', profile_pic: '' }],
  ])('sin foto (%p): NO_PHOTO, no es un error', (body) => {
    expect(classifyProfileResponse(200, body, '1784', now)).toEqual({
      kind: 'no-photo',
    });
  });

  it.each([
    ['http://scontent.cdninstagram.com/a.jpg', 'INVALID_PHOTO_URL'],
    ['https://evil.example.com/a.jpg', 'INVALID_PHOTO_URL'],
    ['https://cdninstagram.com.evil.io/a.jpg', 'INVALID_PHOTO_URL'],
    ['javascript:alert(1)', 'INVALID_PHOTO_URL'],
    [
      cdn('x.cdninstagram.com', new Date(now.getTime() - 1000)),
      'PHOTO_ALREADY_EXPIRED',
    ],
  ])('rechaza la URL %s (%s)', (url, errorCode) => {
    expect(
      classifyProfileResponse(200, { id: '1', profile_pic: url }, '1', now),
    ).toEqual({ kind: 'transient', errorCode });
  });

  it('otra identidad en la respuesta nunca se guarda', () => {
    expect(
      classifyProfileResponse(
        200,
        { id: '999', profile_pic: cdn('x.cdninstagram.com') },
        '1784',
        now,
      ),
    ).toEqual({ kind: 'transient', errorCode: 'ID_MISMATCH' });
  });

  it.each([
    [400, { error: { code: 100, error_subcode: 33 } }, 'META_100_33'],
    [403, { error: { code: 10 } }, 'META_10'],
    [401, { error: { code: 190 } }, 'META_190'],
    [404, undefined, 'HTTP_404'],
  ])(
    'token sin permisos o perfil inaccesible (%i): UNAVAILABLE %s',
    (status, body, errorCode) => {
      expect(classifyProfileResponse(status, body, '1', now)).toEqual({
        kind: 'unavailable',
        errorCode,
      });
    },
  );

  it('429 o límite de Graph: espera Retry-After o 15 minutos', () => {
    expect(classifyProfileResponse(429, {}, '1', now, '120')).toEqual({
      kind: 'rate-limited',
      errorCode: 'HTTP_429',
      retryAfterMs: 120000,
    });
    expect(
      classifyProfileResponse(400, { error: { code: 613 } }, '1', now),
    ).toEqual({
      kind: 'rate-limited',
      errorCode: 'META_613',
      retryAfterMs: 15 * 60 * 1000,
    });
  });

  it.each([500, 502, 503, 408])('%i se reintenta más tarde', (status) => {
    expect(classifyProfileResponse(status, undefined, '1', now)).toEqual({
      kind: 'transient',
      errorCode: `HTTP_${status}`,
    });
  });

  it('nunca guarda una caducidad de más de 14 días', () => {
    const far = new Date(now.getTime() + 400 * 24 * 3600 * 1000);
    expect(
      photoExpiry(new URL(cdn('x.cdninstagram.com', far)), now).getTime(),
    ).toBe(now.getTime() + 14 * 24 * 3600 * 1000);
  });
});

describe('Fotos de perfil: configuración', () => {
  it('apagada por defecto y solo Instagram', () => {
    const config = new ContactPhotosConfig(env({}));
    expect(config).toMatchObject({
      enabled: false,
      channels: ['INSTAGRAM'],
      activeDays: 30,
      perMinute: 20,
    });
    expect(config.isPhotoChannel('WHATSAPP')).toBe(false);
  });
  it('Messenger se activa a mano y WhatsApp no se admite', () => {
    expect(
      new ContactPhotosConfig(
        env({
          CONTACT_PHOTOS_ENABLED: 'true',
          CONTACT_PHOTOS_CHANNELS: 'instagram, FACEBOOK',
        }),
      ).channels,
    ).toEqual(['INSTAGRAM', 'FACEBOOK']);
    expect(
      () =>
        new ContactPhotosConfig(
          env({
            CONTACT_PHOTOS_ENABLED: 'true',
            CONTACT_PHOTOS_CHANNELS: 'WHATSAPP',
          }),
        ),
    ).toThrow('CONTACT_PHOTOS_CHANNELS');
    expect(
      () => new ContactPhotosConfig(env({ CONTACT_PHOTOS_ENABLED: 'TRUE' })),
    ).toThrow('CONTACT_PHOTOS_ENABLED');
    expect(
      () =>
        new ContactPhotosConfig(
          env({
            CONTACT_PHOTOS_ENABLED: 'true',
            CONTACT_PHOTOS_PER_MINUTE: '0',
          }),
        ),
    ).toThrow('CONTACT_PHOTOS_PER_MINUTE');
  });
});
