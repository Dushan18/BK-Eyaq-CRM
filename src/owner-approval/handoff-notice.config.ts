import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { envFlag, envInteger, envValue } from '../common/env-values';

const TEMPLATE_NAME = /^[a-z0-9_]{1,512}$/;
const TEMPLATE_LANGUAGE = /^[a-z]{2,3}(_[A-Z]{2})?$/;
export const DEFAULT_PANEL_URL = 'https://panel.perucheck.cloud';

// The panel's address for a link, without a trailing slash, or null when it is not a
// plain http(s) origin and path (no query, fragment or credentials).
export function panelBaseUrl(value: string) {
  try {
    const url = new URL(value);
    if (
      !['http:', 'https:'].includes(url.protocol) ||
      url.search ||
      url.hash ||
      url.username ||
      url.password
    )
      return null;
    return url.toString().replace(/\/+$/, '');
  } catch {
    return null;
  }
}

// WhatsApp notice to the owner when Samanta hands a conversation to a person. Off by
// default; nothing else is validated while it is off.
@Injectable()
export class HandoffNoticeConfig {
  readonly enabled: boolean;
  // Template approved in Meta (UTILITY), used when the owner's 24-hour window is closed.
  readonly template: string;
  readonly language: string;
  // Notices queued per UTC day at most (a burst of handoffs never floods the owner).
  readonly dailyLimit: number;
  // The panel the free-text notice links to (the template's button has its URL in Meta).
  readonly panelUrl: string;
  constructor(config: ConfigService) {
    this.enabled = envFlag(config, 'HANDOFF_NOTIFY_ENABLED', false);
    this.template =
      envValue(config, 'HANDOFF_NOTIFY_TEMPLATE') ?? 'aviso_atencion_personal';
    this.language =
      envValue(config, 'HANDOFF_NOTIFY_TEMPLATE_LANGUAGE') ?? 'es';
    this.dailyLimit = this.enabled
      ? envInteger(config, 'HANDOFF_NOTIFY_DAILY_LIMIT', 30, 1, 1000)
      : 30;
    const panel = envValue(config, 'HANDOFF_NOTIFY_PANEL_URL');
    this.panelUrl = panelBaseUrl(panel ?? DEFAULT_PANEL_URL) ?? '';
    if (!this.enabled) return;
    if (!TEMPLATE_NAME.test(this.template))
      throw new Error('HANDOFF_NOTIFY_TEMPLATE inválida');
    if (!TEMPLATE_LANGUAGE.test(this.language))
      throw new Error(
        'HANDOFF_NOTIFY_TEMPLATE_LANGUAGE debe ser un código como es o es_PE',
      );
    if (!this.panelUrl)
      throw new Error(
        'HANDOFF_NOTIFY_PANEL_URL debe ser una URL http(s) sin parámetros',
      );
  }
}
