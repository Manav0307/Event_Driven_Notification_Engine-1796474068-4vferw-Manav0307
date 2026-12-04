import pino, { Logger } from 'pino';
import { getEnv } from '../config/env';
import { maskEmail, maskPhone } from './crypto';

const PII_KEYS = new Set(['phone', 'phone_number', 'mobile', 'email', 'email_address']);

function redactObject(value: unknown): unknown {
  if (value === null || value === undefined) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(redactObject);
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      const lower = k.toLowerCase();
      if (PII_KEYS.has(lower) && typeof v === 'string') {
        out[k] = lower.includes('email') ? maskEmail(v) : maskPhone(v);
      } else {
        out[k] = redactObject(v);
      }
    }
    return out;
  }
  return value;
}

function resolveDefaultLogLevel(): string {
  const env = getEnv();
  if (env.NODE_ENV === 'production' && !process.env.LOG_LEVEL) {
    return 'warn';
  }
  if (env.NODE_ENV === 'staging' && !process.env.LOG_LEVEL) {
    return 'info';
  }
  if (env.NODE_ENV === 'test' && !process.env.LOG_LEVEL) {
    return 'silent';
  }
  return env.LOG_LEVEL;
}

export function createLogger(serviceName?: string): Logger {
  const env = getEnv();
  return pino({
    level: resolveDefaultLogLevel(),
    base: {
      service_name: serviceName ?? env.SERVICE_NAME,
    },
    timestamp: () => `,"timestamp":"${new Date().toISOString()}"`,
    formatters: {
      level(label) {
        return { level: label };
      },
      log(obj) {
        return redactObject(obj) as Record<string, unknown>;
      },
    },
    messageKey: 'message',
  });
}

export const logger = createLogger();

export function withCorrelation(correlationId: string): Logger {
  return logger.child({ correlation_id: correlationId });
}
