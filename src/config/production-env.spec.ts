import { assertProductionEnv } from './production-env';

describe('assertProductionEnv', () => {
  const valid = {
    NODE_ENV: 'production',
    JWT_SECRET: 'a'.repeat(48),
    JWT_REFRESH_SECRET: 'b'.repeat(48),
    FRONTEND_RESET_PASSWORD_URL: 'https://crm.example.com/reset-password',
    RESEND_FROM_EMAIL: 'EYAQ Systems <no-reply@example.com>',
  };

  it('no exige nada fuera de producción', () => {
    expect(() => assertProductionEnv({})).not.toThrow();
    expect(() =>
      assertProductionEnv({
        ...valid,
        NODE_ENV: 'development',
        JWT_SECRET: '',
      }),
    ).not.toThrow();
  });

  it('acepta una configuración de producción completa', () => {
    expect(() => assertProductionEnv(valid)).not.toThrow();
  });

  it.each([
    ['JWT_SECRET', { JWT_SECRET: 'corto' }],
    [
      'JWT_SECRET',
      { JWT_SECRET: 'reemplazar-por-un-secreto-seguro-de-ejemplo' },
    ],
    ['JWT_REFRESH_SECRET', { JWT_REFRESH_SECRET: undefined }],
    ['deben ser distintos', { JWT_REFRESH_SECRET: 'a'.repeat(48) }],
    ['FRONTEND_RESET_PASSWORD_URL', { FRONTEND_RESET_PASSWORD_URL: undefined }],
    [
      'FRONTEND_RESET_PASSWORD_URL',
      { FRONTEND_RESET_PASSWORD_URL: 'http://crm.example.com/reset-password' },
    ],
    [
      'FRONTEND_RESET_PASSWORD_URL',
      { FRONTEND_RESET_PASSWORD_URL: 'https://localhost:5173/reset-password' },
    ],
    ['RESEND_FROM_EMAIL', { RESEND_FROM_EMAIL: undefined }],
    [
      'RESEND_FROM_EMAIL',
      { RESEND_FROM_EMAIL: 'EYAQ Systems <onboarding@resend.dev>' },
    ],
  ])('rechaza el arranque si falla %s', (problem, override) => {
    expect(() => assertProductionEnv({ ...valid, ...override })).toThrow(
      problem,
    );
  });

  it('MEDIA_PUBLIC_BASE_URL es opcional, pero si está debe ser https pública', () => {
    expect(() => assertProductionEnv(valid)).not.toThrow();
    expect(() =>
      assertProductionEnv({
        ...valid,
        MEDIA_PUBLIC_BASE_URL: 'https://api.perucheck.cloud/media',
      }),
    ).not.toThrow();
    for (const value of [
      'http://api.perucheck.cloud/media',
      'https://localhost:3000/media',
      'http://localhost:3000/media',
      'https://api.perucheck.cloud/media?token=1',
      'no-es-una-url',
    ])
      expect(() =>
        assertProductionEnv({ ...valid, MEDIA_PUBLIC_BASE_URL: value }),
      ).toThrow('MEDIA_PUBLIC_BASE_URL');
  });

  it('HANDOFF_NOTIFY_PANEL_URL, con el aviso activado, debe ser https pública', () => {
    const on = { ...valid, HANDOFF_NOTIFY_ENABLED: 'true' };
    expect(() => assertProductionEnv(on)).not.toThrow();
    expect(() =>
      assertProductionEnv({
        ...on,
        HANDOFF_NOTIFY_PANEL_URL: 'https://panel.perucheck.cloud',
      }),
    ).not.toThrow();
    for (const value of [
      'http://panel.perucheck.cloud',
      'https://localhost:3001',
      'https://panel.perucheck.cloud/?x=1',
      'no-es-una-url',
    ])
      expect(() =>
        assertProductionEnv({ ...on, HANDOFF_NOTIFY_PANEL_URL: value }),
      ).toThrow('HANDOFF_NOTIFY_PANEL_URL');
    // Apagado, no se revisa.
    expect(() =>
      assertProductionEnv({
        ...valid,
        HANDOFF_NOTIFY_PANEL_URL: 'http://localhost:3001',
      }),
    ).not.toThrow();
  });

  it('enumera todos los problemas a la vez', () => {
    expect(() => assertProductionEnv({ NODE_ENV: 'production' })).toThrow(
      /JWT_SECRET[\s\S]*JWT_REFRESH_SECRET[\s\S]*FRONTEND_RESET_PASSWORD_URL[\s\S]*RESEND_FROM_EMAIL/,
    );
  });
});
