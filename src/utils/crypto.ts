import crypto from 'crypto';
import { getEnv } from '../config/env';

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 12;

/**
 * Encrypts a plaintext PII string using AES-256-GCM.
 * Output format: ivHex:authTagHex:cipherTextHex
 */
export function encryptPii(plaintext: string): string {
  const key = Buffer.from(getEnv().PII_ENCRYPTION_KEY, 'hex');
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted.toString('hex')}`;
}

/**
 * Decrypts a ciphertext produced by encryptPii.
 */
export function decryptPii(ciphertext: string): string {
  const parts = ciphertext.split(':');
  if (parts.length !== 3) {
    throw new Error('Invalid encrypted PII format');
  }
  const [ivHex, tagHex, dataHex] = parts;
  if (!ivHex || !tagHex || !dataHex) {
    throw new Error('Malformed encrypted PII payload');
  }
  const key = Buffer.from(getEnv().PII_ENCRYPTION_KEY, 'hex');
  const decipher = crypto.createDecipheriv(ALGORITHM, key, Buffer.from(ivHex, 'hex'));
  decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(dataHex, 'hex')),
    decipher.final(),
  ]);
  return decrypted.toString('utf8');
}

/**
 * Generates a deterministic HMAC-SHA256 blind index for encrypted PII columns.
 */
export function hashPiiForLookup(value: string): string {
  const key = Buffer.from(getEnv().PII_HMAC_KEY, 'hex');
  return crypto.createHmac('sha256', key).update(value.trim().toLowerCase()).digest('hex');
}

/**
 * Masks a phone number for logs, e.g. +919876541234 -> +91XXXX1234.
 */
export function maskPhone(phone: string): string {
  const cleaned = phone.trim();
  if (cleaned.length <= 4) {
    return 'XXXX';
  }
  const lastFour = cleaned.slice(-4);
  if (cleaned.startsWith('+91') && cleaned.length >= 7) {
    return `+91XXXX${lastFour}`;
  }
  if (cleaned.startsWith('+') && cleaned.length > 6) {
    return `${cleaned.slice(0, 3)}XXXX${lastFour}`;
  }
  return `XXXX${lastFour}`;
}

/**
 * Masks an email address for logs, e.g. shah@domain.com -> s***@domain.com.
 */
export function maskEmail(email: string): string {
  const trimmed = email.trim();
  const atIndex = trimmed.indexOf('@');
  if (atIndex <= 0) {
    return '***';
  }
  const firstChar = trimmed[0] ?? '*';
  const domain = trimmed.slice(atIndex);
  return `${firstChar}***${domain}`;
}
