import { getEnv } from '../../config/env';
import type { NotificationChannel } from '../../database/models/types';

export type ProviderEffectiveMode = 'live' | 'mock' | 'disabled';

export interface PreparedNotification {
  notificationId: string;
  correlationId: string;
  eventType: string;
  userId: string;
  recipient: string; // phone, email, device token, userId, or webhook URL
  channel: NotificationChannel;
  priority: number;
  subject?: string;
  body: string;
  html?: string;
  title?: string;
  data?: Record<string, unknown>;
  whatsappTemplate?: string;
  whatsappParameters?: string[];
}

export interface DeliveryResult {
  success: boolean;
  provider: string;
  externalId?: string;
  status: 'SENT' | 'DELIVERED' | 'FAILED';
  failureType?: 'TRANSIENT' | 'PERMANENT' | 'CONFIGURATION_ERROR';
  errorCode?: string;
  errorMessage?: string;
  costPaisa: number;
  latencyMs: number;
  previewUrl?: string;
  mode: ProviderEffectiveMode;
}

export interface DeliveryStatus {
  externalId: string;
  status: 'QUEUED' | 'SENT' | 'DELIVERED' | 'READ' | 'BOUNCED' | 'FAILED';
  updatedAt: string;
  raw?: Record<string, unknown>;
}

export interface ValidationResult {
  valid: boolean;
  reason?: string;
}

export interface QuotaInfo {
  provider: string;
  remaining: number;
  limit: number;
  rateLimitPerSec: number;
  resetsAt: string;
}

/**
 * Unified DeliveryProvider interface per Part A Section A3.3.
 */
export interface DeliveryProvider {
  readonly name: string;
  readonly channel: NotificationChannel;
  readonly priorityOrder: number;
  readonly defaultCostPaisa: number;

  getEffectiveMode(): ProviderEffectiveMode;
  send(notification: PreparedNotification): Promise<DeliveryResult>;
  getStatus(externalId: string): Promise<DeliveryStatus>;
  validateRecipient(address: string): Promise<ValidationResult>;
  getQuota(): Promise<QuotaInfo>;
}

/**
 * Resolves per-provider operational mode cleanly:
 * - PROVIDER_MODE=mock -> always 'mock'
 * - PROVIDER_MODE=hybrid or sandbox -> 'live' if credentials present,
 *   else 'mock' when ALLOW_MOCK_FALLBACK=true (and not strict prod), else 'disabled'.
 */
export function resolveProviderEffectiveMode(hasCredentials: boolean): ProviderEffectiveMode {
  const env = getEnv();
  if (env.PROVIDER_MODE === 'mock') {
    return 'mock';
  }
  if (hasCredentials) {
    return 'live';
  }
  if (env.ALLOW_MOCK_FALLBACK && env.NODE_ENV !== 'production') {
    return 'mock';
  }
  return 'disabled';
}
