import {
  decryptPii,
  encryptPii,
  hashPiiForLookup,
  maskEmail,
  maskPhone,
} from '../../src/utils/crypto';
import { applySegmentOverrides } from '../../src/preferences/preferenceService';
import { isValidTransition } from '../../src/notifications/state-machine/stateMachine';

describe('Crypto PII Protection, Preference Layers & State Machine', () => {
  it('encrypts and decrypts phone and email cleanly with random IVs', () => {
    const phone = '+919876543210';
    const c1 = encryptPii(phone);
    const c2 = encryptPii(phone);
    expect(c1).not.toBe(c2);
    expect(decryptPii(c1)).toBe(phone);
    expect(decryptPii(c2)).toBe(phone);
  });

  it('produces deterministic HMAC blind index independent of case/whitespace', () => {
    expect(hashPiiForLookup(' User@Example.com ')).toBe(hashPiiForLookup('user@example.com'));
  });

  it('masks phone numbers and email addresses for structured logs', () => {
    expect(maskPhone('+919876541234')).toBe('+91XXXX1234');
    expect(maskEmail('shah@domain.com')).toBe('s***@domain.com');
  });

  it('applies segment overrides for premium and passive users', () => {
    const baseTxnx = {
      category: 'TXNX' as const,
      channels: { sms: true, email: true, push: true, whatsapp: false, in_app: true },
      digest_mode: 'immediate' as const,
    };
    const premiumTxnx = applySegmentOverrides(baseTxnx, 'premium');
    expect(premiumTxnx.channels.whatsapp).toBe(true);

    const baseMktx = {
      category: 'MKTX' as const,
      channels: { sms: true, email: true, push: true, whatsapp: false, in_app: true },
      digest_mode: 'immediate' as const,
    };
    const passiveMktx = applySegmentOverrides(baseMktx, 'passive');
    expect(passiveMktx.channels.sms).toBe(false);
    expect(passiveMktx.digest_mode).toBe('daily');
  });

  it('enforces legal state machine transitions and rejects illegal jumps', () => {
    expect(isValidTransition('CREATED', 'ENRICHED')).toBe(true);
    expect(isValidTransition('ENRICHED', 'DND')).toBe(true);
    expect(isValidTransition('QUEUED', 'SENT')).toBe(true);
    expect(isValidTransition('CREATED', 'DELIVERED')).toBe(false);
    expect(isValidTransition('READ', 'QUEUED')).toBe(false);
  });
});
