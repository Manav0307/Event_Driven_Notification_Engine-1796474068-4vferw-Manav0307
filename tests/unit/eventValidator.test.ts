import { createTestEvent } from '../../src/events/factory';
import { getAllEventDefinitions, EventCode } from '../../src/events/taxonomy';
import { validateIngestEvent } from '../../src/events/validators/event.validator';
import { ValidationError } from '../../src/utils/errors';

describe('Event Taxonomy & Strict Payload Validation', () => {
  const allDefinitions = getAllEventDefinitions();

  it('defines all 25 financial event types across 5 categories', () => {
    expect(allDefinitions).toHaveLength(25);
    const categories = new Set(allDefinitions.map((d) => d.category));
    expect(categories).toEqual(new Set(['TXNX', 'RISK', 'SIPX', 'MKTX', 'REGX']));
  });

  it.each(allDefinitions.map((d) => [d.code]))(
    'validates valid generated payload for %s',
    (code) => {
      const event = createTestEvent(code as EventCode);
      const validated = validateIngestEvent(event);
      expect(validated.event_type).toBe(code);
      expect(validated.user_id).toBe(event.user_id);
    },
  );

  it('rejects unknown fields in top-level envelope (no allowUnknown)', () => {
    const event = {
      ...createTestEvent('TXNX-001'),
      unexpected_root_field: 'malicious',
    };
    expect(() => validateIngestEvent(event)).toThrow(ValidationError);
  });

  it('rejects unknown fields inside event payload', () => {
    const base = createTestEvent('TXNX-001');
    const event = {
      ...base,
      payload: { ...base.payload, extra_field: 123 },
    };
    expect(() => validateIngestEvent(event)).toThrow(ValidationError);
  });

  it('rejects RISK-001 with non-positive shortfall_amount and past deadline with 422 details', () => {
    const base = createTestEvent('RISK-001');
    const event = {
      ...base,
      payload: {
        ...base.payload,
        shortfall_amount: -500,
        deadline: '2020-01-01T00:00:00.000Z',
      },
    };
    try {
      validateIngestEvent(event);
      fail('Expected ValidationError');
    } catch (err) {
      expect(err).toBeInstanceOf(ValidationError);
      const valErr = err as ValidationError;
      expect(valErr.statusCode).toBe(422);
      expect(valErr.code).toBe('VALIDATION_FAILED');
      expect(valErr.details?.some((d) => d.field === 'payload.shortfall_amount')).toBe(true);
      expect(valErr.details?.some((d) => d.field === 'payload.deadline')).toBe(true);
    }
  });

  it('rejects invalid event_type code', () => {
    const event = {
      ...createTestEvent('TXNX-001'),
      event_type: 'INVALID-999',
    };
    expect(() => validateIngestEvent(event)).toThrow(ValidationError);
  });

  it('rejects invalid URL in TXNX-003 support_link', () => {
    const base = createTestEvent('TXNX-003');
    const event = {
      ...base,
      payload: { ...base.payload, support_link: 'not-a-url' },
    };
    expect(() => validateIngestEvent(event)).toThrow(ValidationError);
  });

  it('rejects RISK-005 allocation_pct above 100', () => {
    const base = createTestEvent('RISK-005');
    const event = {
      ...base,
      payload: { ...base.payload, allocation_pct: 125 },
    };
    expect(() => validateIngestEvent(event)).toThrow(ValidationError);
  });
});
