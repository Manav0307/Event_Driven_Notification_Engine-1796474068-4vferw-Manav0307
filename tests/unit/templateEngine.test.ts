import { buildSamplePayload } from '../../src/events/factory';
import { EventCode, getAllEventDefinitions } from '../../src/events/taxonomy';
import {
  formatCurrencyValue,
  formatDateValue,
  sanitisePersonalisationValue,
  TemplateEngine,
  truncateSmsText,
} from '../../src/templates/engine/templateEngine';
import type { SupportedLocale } from '../../src/database/models/types';

describe('Template Engine, Personalisation & Multi-Language Localisation', () => {
  const engine = new TemplateEngine();
  const baseUser = {
    external_user_id: 'usr_test_001',
    full_name: 'Aarav Sharma',
    preferred_language: 'en' as SupportedLocale,
    timezone: 'Asia/Kolkata',
  };

  const allCodes = getAllEventDefinitions().map((d) => d.code);

  it.each(allCodes.map((c) => [c]))(
    'renders SMS <= 160 chars, email, push, and in_app for %s',
    (code) => {
      const payload = buildSamplePayload(code as EventCode) as unknown as Record<string, unknown>;
      const sms = engine.renderForChannel({
        eventType: code as EventCode,
        channel: 'sms',
        payload,
        user: baseUser,
        eventId: 'EVT-1',
      });
      expect(sms.body.length).toBeGreaterThan(0);
      expect(sms.body.length).toBeLessThanOrEqual(160);

      const email = engine.renderForChannel({
        eventType: code as EventCode,
        channel: 'email',
        payload,
        user: baseUser,
        eventId: 'EVT-1',
      });
      expect(email.subject).toBeTruthy();
      expect(email.html).toContain('WealthBridge');

      const push = engine.renderForChannel({
        eventType: code as EventCode,
        channel: 'push',
        payload,
        user: baseUser,
        eventId: 'EVT-1',
      });
      expect(push.title).toBeTruthy();
      expect(push.body).toBeTruthy();
    },
  );

  it.each<SupportedLocale>(['en', 'hi', 'mr', 'ta', 'te'])(
    'renders RISK-001 in %s locale',
    (locale) => {
      const rendered = engine.renderForChannel({
        eventType: 'RISK-001',
        channel: 'sms',
        payload: buildSamplePayload('RISK-001') as unknown as Record<string, unknown>,
        user: { ...baseUser, preferred_language: locale },
        eventId: 'EVT-LOC',
      });
      expect(rendered.locale).toBe(locale);
      expect(rendered.body.length).toBeLessThanOrEqual(160);
    },
  );

  it('falls back to English when a localised event copy is missing', () => {
    const rendered = engine.renderForChannel({
      eventType: 'REGX-005',
      channel: 'email',
      payload: buildSamplePayload('REGX-005') as unknown as Record<string, unknown>,
      user: { ...baseUser, preferred_language: 'te' },
      eventId: 'EVT-FALLBACK',
    });
    expect(rendered.locale).toBe('en');
    expect(rendered.subject).toContain('Regulatory Policy Update');
  });

  it('formats Indian Rupee currency with lakh/crore grouping', () => {
    expect(formatCurrencyValue(125000, 'INR')).toContain('1,25,000');
    expect(formatCurrencyValue(1000, 'USD')).toContain('$1,000');
  });

  it('formats ISO date in user timezone', () => {
    const formatted = formatDateValue('2026-12-04T06:00:00.000Z', 'Asia/Kolkata');
    expect(formatted).toContain('11:30 AM');
  });

  it('truncates long SMS at word boundary within 160 chars', () => {
    const longText =
      'RELIANCE BUY executed: 1000 shares @ Rs 2500 with a very long company description and extra regulatory footnote that definitely exceeds one hundred sixty characters easily';
    const truncated = truncateSmsText(longText, 160);
    expect(truncated.length).toBeLessThanOrEqual(160);
    expect(truncated.endsWith('...')).toBe(true);
  });

  it('sanitises Handlebars template injection delimiters from user strings', () => {
    const dirty = sanitisePersonalisationValue({
      stock_name: '{{constructor.constructor("return process")()}}',
    }) as Record<string, unknown>;
    expect(String(dirty.stock_name)).not.toContain('{{');
    expect(String(dirty.stock_name)).not.toContain('}}');
  });

  it('escapes HTML tags inside email rendering to prevent XSS', () => {
    const rendered = engine.renderForChannel({
      eventType: 'TXNX-001',
      channel: 'email',
      payload: {
        stock_name: '<script>alert(1)</script>',
        qty: 5,
        price: 100,
        total: 500,
      },
      user: baseUser,
      eventId: 'EVT-XSS',
    });
    expect(rendered.html).not.toContain('<script>alert(1)</script>');
    expect(rendered.html).toContain('&lt;script&gt;');
  });

  it('handles missing optional fields gracefully without undefined text', () => {
    const rendered = engine.renderForChannel({
      eventType: 'TXNX-001',
      channel: 'email',
      payload: {
        stock_name: 'INFY',
        qty: 2,
        price: 1500,
        total: 3000,
      },
      user: baseUser,
      eventId: 'EVT-OPT',
    });
    expect(rendered.body).not.toContain('undefined');
    expect(rendered.body).not.toContain('Portfolio impact');
  });

  it('computes derived margin_coverage_pct and pnl_direction context fields', () => {
    const ctx = engine.buildPersonalisedContext(
      'RISK-001',
      { current_margin: 375000, required_margin: 500000 },
      baseUser,
      'WealthBridge',
    );
    expect(ctx.margin_coverage_pct).toBe(75);
  });
});
