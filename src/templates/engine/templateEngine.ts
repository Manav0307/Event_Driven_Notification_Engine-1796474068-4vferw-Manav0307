import fs from 'fs';
import path from 'path';
import Handlebars from 'handlebars';
import { DateTime } from 'luxon';
import type { EventCode } from '../../events/taxonomy';
import type {
  DecryptedUserContext,
  NotificationChannel,
  SupportedLocale,
} from '../../database/models/types';
import { TemplateRegistry } from '../definitions/registry';

export interface RenderedChannelPayload {
  channel: NotificationChannel;
  template_id: string;
  template_version: number;
  locale: SupportedLocale;
  subject?: string;
  body: string;
  html?: string;
  title?: string;
  data?: Record<string, unknown>;
  whatsapp_template?: string;
  whatsapp_parameters?: string[];
}

const MAX_SMS_CHARS = 160;

/**
 * Strips Handlebars delimiter sequences from user-controlled values
 * to prevent template injection attacks (Section A10.1B).
 */
export function sanitisePersonalisationValue(value: unknown): unknown {
  if (typeof value === 'string') {
    return value.replace(/\{\{/g, '').replace(/\}\}/g, '').trim();
  }
  if (Array.isArray(value)) {
    return value.map(sanitisePersonalisationValue);
  }
  if (value !== null && typeof value === 'object') {
    const cleaned: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      cleaned[k] = sanitisePersonalisationValue(v);
    }
    return cleaned;
  }
  return value;
}

export function formatCurrencyValue(amount: unknown, currency = 'INR'): string {
  const num = Number(amount);
  if (!Number.isFinite(num)) {
    return String(amount ?? '0');
  }
  if (currency.toUpperCase() === 'USD') {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: 'USD',
      maximumFractionDigits: 2,
    }).format(num);
  }
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 2,
  }).format(num);
}

export function formatDateValue(isoDate: unknown, timezone = 'Asia/Kolkata'): string {
  if (typeof isoDate !== 'string' || !isoDate) {
    return '';
  }
  const dt = DateTime.fromISO(isoDate, { zone: 'utc' }).setZone(timezone || 'Asia/Kolkata');
  if (!dt.isValid) {
    return isoDate;
  }
  return dt.toFormat('dd LLL hh:mm a');
}

/**
 * Truncates SMS content at a word boundary within 160 chars, preserving meaning.
 */
export function truncateSmsText(text: string, maxLen = MAX_SMS_CHARS, link?: string): string {
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (normalized.length <= maxLen) {
    return normalized;
  }
  const suffix = link ? `... ${link}` : '...';
  const budget = Math.max(20, maxLen - suffix.length);
  const sliced = normalized.slice(0, budget);
  const lastSpace = sliced.lastIndexOf(' ');
  const cleanCut = lastSpace > 15 ? sliced.slice(0, lastSpace) : sliced;
  return `${cleanCut}${suffix}`.slice(0, maxLen);
}

export class TemplateEngine {
  private readonly hbs: typeof Handlebars;
  private readonly registry: TemplateRegistry;
  private readonly emailHtmlTemplate: HandlebarsTemplateDelegate;
  private readonly emailTextTemplate: HandlebarsTemplateDelegate;

  constructor(
    registry = new TemplateRegistry(),
    templatesRootDir = path.resolve(__dirname, '../../../templates'),
  ) {
    this.registry = registry;
    this.hbs = Handlebars.create();
    this.registerHelpers();

    const htmlPath = path.join(templatesRootDir, 'email-base.hbs');
    const txtPath = path.join(templatesRootDir, 'email-base.txt');
    const htmlSource = fs.existsSync(htmlPath)
      ? fs.readFileSync(htmlPath, 'utf8')
      : '<html><body><p>{{body_text}}</p></body></html>';
    const txtSource = fs.existsSync(txtPath) ? fs.readFileSync(txtPath, 'utf8') : '{{body_text}}';

    this.emailHtmlTemplate = this.hbs.compile(htmlSource);
    this.emailTextTemplate = this.hbs.compile(txtSource, { noEscape: true });
  }

  private registerHelpers(): void {
    this.hbs.registerHelper('formatCurrency', (amount: unknown, currency: unknown) =>
      formatCurrencyValue(amount, typeof currency === 'string' ? currency : 'INR'),
    );
    this.hbs.registerHelper('formatDate', (isoDate: unknown, tz: unknown) =>
      formatDateValue(isoDate, typeof tz === 'string' ? tz : 'Asia/Kolkata'),
    );
    this.hbs.registerHelper('truncateSms', (text: unknown, maxLen: unknown) =>
      truncateSmsText(String(text ?? ''), typeof maxLen === 'number' ? maxLen : MAX_SMS_CHARS),
    );
    this.hbs.registerHelper('eq', (a: unknown, b: unknown) => a === b);
  }

  private compileAndRender(
    templateStr: string,
    context: Record<string, unknown>,
    escapeHtml: boolean,
  ): string {
    const compiled = this.hbs.compile(templateStr, { noEscape: !escapeHtml });
    return compiled(context, {
      allowProtoPropertiesByDefault: false,
      allowProtoMethodsByDefault: false,
    });
  }

  /**
   * Builds personalised context with derived fields and safe missing-field defaults.
   */
  public buildPersonalisedContext(
    eventType: EventCode,
    payload: Record<string, unknown>,
    user: Pick<DecryptedUserContext, 'full_name' | 'preferred_language' | 'timezone'>,
    appName: string,
  ): Record<string, unknown> {
    const sanitised = sanitisePersonalisationValue(payload) as Record<string, unknown>;
    const def = this.registry.selectTemplateVersion(eventType);

    const ctx: Record<string, unknown> = {
      app_name: appName,
      user_name: user.full_name || 'Investor',
      user_language: user.preferred_language || 'en',
      timezone: user.timezone || 'Asia/Kolkata',
      ...sanitised,
    };

    // Derived financial fields
    if (typeof sanitised.pnl === 'number') {
      ctx.pnl_direction = sanitised.pnl >= 0 ? 'Profit' : 'Loss';
    }
    if (
      typeof sanitised.current_margin === 'number' &&
      typeof sanitised.required_margin === 'number' &&
      sanitised.required_margin > 0
    ) {
      ctx.margin_coverage_pct = Math.round(
        (sanitised.current_margin / sanitised.required_margin) * 100,
      );
    }

    // Fill missing optional fields gracefully with empty/fallback defaults
    for (const field of def.personalisation_fields) {
      if (ctx[field] === undefined || ctx[field] === null) {
        ctx[field] = '';
      }
    }

    return ctx;
  }

  public renderForChannel(params: {
    eventType: EventCode;
    channel: NotificationChannel;
    payload: Record<string, unknown>;
    user: Pick<
      DecryptedUserContext,
      'external_user_id' | 'full_name' | 'preferred_language' | 'timezone'
    >;
    eventId: string;
  }): RenderedChannelPayload {
    const { eventType, channel, payload, user, eventId } = params;
    const def = this.registry.selectTemplateVersion(eventType, user.external_user_id);
    this.registry.assertTemplateApprovedForDispatch(def);
    const { copy, resolvedLocale, appName } = this.registry.getLocaleCopy(
      eventType,
      user.preferred_language,
    );
    const ctx = this.buildPersonalisedContext(eventType, payload, user, appName);

    if (channel === 'sms' || channel === 'ivr_call') {
      const rawBody = copy.sms ?? `${eventType}: Action required. -${appName}`;
      const rendered = this.compileAndRender(rawBody, ctx, false);
      const body = channel === 'sms' ? truncateSmsText(rendered, def.max_sms_length) : rendered;
      return {
        channel,
        template_id: def.template_id,
        template_version: def.version,
        locale: resolvedLocale,
        body,
      };
    }

    if (channel === 'email') {
      const subject = this.compileAndRender(
        copy.email_subject ?? `${appName} Notification (${eventType})`,
        ctx,
        false,
      );
      const bodyText = this.compileAndRender(
        copy.email_body ?? `${eventType} notification triggered.`,
        ctx,
        false,
      );
      const html = this.emailHtmlTemplate(
        {
          locale: resolvedLocale,
          app_name: appName,
          subject,
          body_text: bodyText,
          action_url:
            typeof ctx.submission_link === 'string' && ctx.submission_link
              ? ctx.submission_link
              : typeof ctx.download_link === 'string' && ctx.download_link
                ? ctx.download_link
                : undefined,
        },
        {
          allowProtoPropertiesByDefault: false,
          allowProtoMethodsByDefault: false,
        },
      );
      const text = this.emailTextTemplate(
        { app_name: appName, body_text: bodyText },
        {
          allowProtoPropertiesByDefault: false,
          allowProtoMethodsByDefault: false,
        },
      );
      return {
        channel,
        template_id: def.template_id,
        template_version: def.version,
        locale: resolvedLocale,
        subject,
        body: text,
        html,
      };
    }

    if (channel === 'push') {
      const title = this.compileAndRender(copy.push_title ?? appName, ctx, false);
      const body = this.compileAndRender(copy.push_body ?? `${eventType} alert`, ctx, false);
      return {
        channel,
        template_id: def.template_id,
        template_version: def.version,
        locale: resolvedLocale,
        title,
        body,
        data: {
          event_type: eventType,
          event_id: eventId,
        },
      };
    }

    if (channel === 'whatsapp') {
      const body = this.compileAndRender(copy.sms ?? copy.push_body ?? `${eventType}`, ctx, false);
      const paramsList = def.personalisation_fields.map((f) => String(ctx[f] ?? ''));
      return {
        channel,
        template_id: def.template_id,
        template_version: def.version,
        locale: resolvedLocale,
        body,
        whatsapp_template: copy.whatsapp_template ?? `${eventType.toLowerCase()}_v1`,
        whatsapp_parameters: paramsList,
      };
    }

    // in_app or webhook
    const title = this.compileAndRender(
      copy.in_app_title ?? copy.push_title ?? eventType,
      ctx,
      false,
    );
    const body = this.compileAndRender(
      copy.in_app_body ?? copy.push_body ?? `${eventType}`,
      ctx,
      false,
    );
    return {
      channel,
      template_id: def.template_id,
      template_version: def.version,
      locale: resolvedLocale,
      title,
      body,
      data: ctx,
    };
  }
}
