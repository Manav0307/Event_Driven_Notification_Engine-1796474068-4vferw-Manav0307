import { AuthService } from '../../src/api/middleware/authMiddleware';
import { validateIngestEvent } from '../../src/events/validators/event.validator';
import { TemplateEngine } from '../../src/templates/engine/templateEngine';
import { ValidationError } from '../../src/utils/errors';

describe('OWASP Top 10 & API Security Verification', () => {
  it('blocks JWT tampering and algorithm-none attacks', () => {
    const auth = new AuthService(null);
    const { access_token } = auth.issueTokenPair('admin_1', 'ADMIN');
    const parts = access_token.split('.');
    const forgedHeader = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString(
      'base64url',
    );
    const forged = `${forgedHeader}.${parts[1]}.`;

    expect(() => auth.verifyAccessToken(forged)).toThrow('Invalid or expired access token');
    expect(() => auth.verifyAccessToken(`${parts[0]}.${parts[1]}.tampered`)).toThrow(
      'Invalid or expired access token',
    );
  });

  it('prevents Handlebars prototype pollution / template injection and HTML XSS', () => {
    const engine = new TemplateEngine();
    const rendered = engine.renderForChannel({
      eventType: 'TXNX-001',
      channel: 'email',
      payload: {
        stock_name: '{{#with this}}{{lookup . "constructor"}}{{/with}}<img src=x onerror=alert(1)>',
        qty: 1,
        price: 100,
        total: 100,
      },
      user: {
        external_user_id: 'u1',
        full_name: '<script>evil()</script>',
        preferred_language: 'en',
        timezone: 'Asia/Kolkata',
      },
      eventId: 'EVT-SEC',
    });

    expect(rendered.html).not.toContain('<script>');
    expect(rendered.html).not.toContain('<img src=x');
    expect(rendered.html).not.toContain('{{');
    expect(rendered.html).not.toContain('}}');
    expect(rendered.html).not.toContain('native code');
  });

  it('rejects mass-assignment / unexpected payload keys via strict Zod schema', () => {
    expect(() =>
      validateIngestEvent({
        event_type: 'TXNX-001',
        event_id: 'EVT-1',
        source_system: 'test',
        timestamp: new Date().toISOString(),
        user_id: 'u1',
        isAdmin: true,
        payload: { stock_name: 'TCS', qty: 1, price: 100, total: 100 },
      }),
    ).toThrow(ValidationError);
  });
});
