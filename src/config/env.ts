import dotenv from 'dotenv';
import { z } from 'zod';

dotenv.config();

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'staging', 'production', 'test']).default('development'),
  PORT: z.coerce.number().int().positive().default(3000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('debug'),
  SERVICE_NAME: z.string().min(1).default('notification-engine'),

  DB_HOST: z.string().min(1).default('localhost'),
  DB_PORT: z.coerce.number().int().positive().default(5432),
  DB_NAME: z.string().min(1).default('notification_engine'),
  DB_USER: z.string().min(1).default('notification_user'),
  DB_PASSWORD: z.string().default('change_me_pg_password'),
  DB_SSL: z
    .string()
    .optional()
    .transform((v) => v === 'true'),
  DB_POOL_MIN: z.coerce.number().int().min(1).default(2),
  DB_POOL_MAX: z.coerce.number().int().min(2).default(20),

  REDIS_HOST: z.string().min(1).default('localhost'),
  REDIS_PORT: z.coerce.number().int().positive().default(6379),
  REDIS_PASSWORD: z.string().default('change_me_redis_password'),

  KAFKA_BROKERS: z.string().min(1).default('localhost:9092'),
  KAFKA_CLIENT_ID: z.string().min(1).default('notification-engine'),
  KAFKA_GROUP_CRITICAL: z.string().min(1).default('cg-critical-notifications'),
  KAFKA_GROUP_STANDARD: z.string().min(1).default('cg-standard-notifications'),
  KAFKA_SESSION_TIMEOUT_MS: z.coerce.number().int().positive().default(10000),
  KAFKA_HEARTBEAT_INTERVAL_MS: z.coerce.number().int().positive().default(3000),
  KAFKA_MAX_POLL_INTERVAL_MS: z.coerce.number().int().positive().default(300000),

  RABBITMQ_URL: z
    .string()
    .min(1)
    .default('amqp://notification_rmq:change_me_rmq_password@localhost:5672'),

  PII_ENCRYPTION_KEY: z
    .string()
    .length(64)
    .default('0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'),
  PII_HMAC_KEY: z
    .string()
    .length(64)
    .default('fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210'),
  JWT_ACCESS_SECRET: z.string().min(16).default('dev_jwt_access_secret_replace_in_prod'),
  JWT_REFRESH_SECRET: z.string().min(16).default('dev_jwt_refresh_secret_replace_in_prod'),
  JWT_ACCESS_TTL: z.string().default('1h'),

  DEFAULT_TIMEZONE: z.string().default('Asia/Kolkata'),
  DEFAULT_QUIET_HOURS_START: z.string().default('21:00'),
  DEFAULT_QUIET_HOURS_END: z.string().default('08:00'),
  DEDUP_TTL_SECONDS: z.coerce.number().int().positive().default(300),
  DAILY_NOTIFICATION_BUDGET: z.coerce.number().int().positive().default(15),
  WHATSAPP_BUSINESS_TIER: z.coerce.number().int().min(1).max(4).default(2),
  WHATSAPP_RATE_LIMIT_PER_SEC: z.coerce.number().int().positive().default(80),

  PROVIDER_MODE: z.enum(['mock', 'hybrid', 'sandbox']).default('mock'),
  ALLOW_MOCK_FALLBACK: z
    .string()
    .optional()
    .transform((v) => v !== 'false'),
  MSG91_AUTH_KEY: z.string().default(''),
  MSG91_SENDER_ID: z.string().default('ZTHETA'),
  MSG91_TEMPLATE_ID: z.string().default(''),
  MSG91_WEBHOOK_SECRET: z.string().default('dev_msg91_webhook_secret'),
  TWILIO_ACCOUNT_SID: z.string().default(''),
  TWILIO_AUTH_TOKEN: z.string().default(''),
  TWILIO_FROM_NUMBER: z.string().default(''),
  TWILIO_WEBHOOK_SECRET: z.string().default('dev_twilio_webhook_secret'),
  SMTP_HOST: z.string().default('smtp.ethereal.email'),
  SMTP_PORT: z.coerce.number().int().positive().default(587),
  SMTP_USER: z.string().default(''),
  SMTP_PASS: z.string().default(''),
  SMTP_FROM: z.string().default('notifications@zethetawealth.test'),
  FCM_PROJECT_ID: z.string().default(''),
  FCM_CLIENT_EMAIL: z.string().default(''),
  FCM_PRIVATE_KEY: z.string().default(''),
  WHATSAPP_PHONE_NUMBER_ID: z.string().default(''),
  WHATSAPP_ACCESS_TOKEN: z.string().default(''),
  WHATSAPP_WEBHOOK_SECRET: z.string().default('dev_whatsapp_webhook_secret'),
  ALERT_WEBHOOK_URL: z.string().default(''),
});

export type AppEnv = z.infer<typeof envSchema>;

let cachedEnv: AppEnv | null = null;

export function getEnv(): AppEnv {
  if (!cachedEnv) {
    cachedEnv = envSchema.parse(process.env);
  }
  return cachedEnv;
}

export function resetEnvCache(): void {
  cachedEnv = null;
}
