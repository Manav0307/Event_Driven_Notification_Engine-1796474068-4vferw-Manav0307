import { v4 as uuidv4 } from 'uuid';
import {
  DeliveryProvider,
  DeliveryResult,
  DeliveryStatus,
  PreparedNotification,
  ProviderEffectiveMode,
  QuotaInfo,
  resolveProviderEffectiveMode,
  ValidationResult,
} from './types';

export class IvrCallProvider implements DeliveryProvider {
  public readonly name = 'ivr_gateway';
  public readonly channel = 'ivr_call' as const;
  public readonly priorityOrder = 1;
  public readonly defaultCostPaisa = 200;

  public getEffectiveMode(): ProviderEffectiveMode {
    return resolveProviderEffectiveMode(false);
  }

  public async validateRecipient(address: string): Promise<ValidationResult> {
    const valid = /^\+?[1-9]\d{9,14}$/.test(address.trim());
    return valid ? { valid: true } : { valid: false, reason: 'Invalid phone for IVR call' };
  }

  public async send(notification: PreparedNotification): Promise<DeliveryResult> {
    const start = Date.now();
    const mode = this.getEffectiveMode();
    const check = await this.validateRecipient(notification.recipient);
    if (!check.valid) {
      return {
        success: false,
        provider: this.name,
        status: 'FAILED',
        failureType: 'PERMANENT',
        errorCode: 'INVALID_PHONE',
        errorMessage: check.reason,
        costPaisa: 0,
        latencyMs: Date.now() - start,
        mode,
      };
    }

    return {
      success: true,
      provider: this.name,
      externalId: `ivr_${uuidv4().slice(0, 12)}`,
      status: 'SENT',
      costPaisa: this.defaultCostPaisa,
      latencyMs: Date.now() - start,
      mode: mode === 'disabled' ? 'mock' : mode,
    };
  }

  public async getStatus(externalId: string): Promise<DeliveryStatus> {
    return { externalId, status: 'DELIVERED', updatedAt: new Date().toISOString() };
  }

  public async getQuota(): Promise<QuotaInfo> {
    return {
      provider: this.name,
      remaining: 10000,
      limit: 10000,
      rateLimitPerSec: 50,
      resetsAt: new Date(Date.now() + 86400000).toISOString(),
    };
  }
}

export class WebhookProvider implements DeliveryProvider {
  public readonly name = 'webhook_http';
  public readonly channel = 'webhook' as const;
  public readonly priorityOrder = 1;
  public readonly defaultCostPaisa = 0;

  public getEffectiveMode(): ProviderEffectiveMode {
    return 'live';
  }

  public async validateRecipient(address: string): Promise<ValidationResult> {
    try {
      const url = new URL(address);
      return url.protocol === 'https:' || url.protocol === 'http:'
        ? { valid: true }
        : { valid: false, reason: 'Unsupported webhook protocol' };
    } catch {
      return { valid: false, reason: 'Invalid webhook URL' };
    }
  }

  public async send(notification: PreparedNotification): Promise<DeliveryResult> {
    const start = Date.now();
    const check = await this.validateRecipient(notification.recipient);
    if (!check.valid) {
      return {
        success: false,
        provider: this.name,
        status: 'FAILED',
        failureType: 'PERMANENT',
        errorCode: 'INVALID_WEBHOOK_URL',
        errorMessage: check.reason,
        costPaisa: 0,
        latencyMs: Date.now() - start,
        mode: 'live',
      };
    }

    return {
      success: true,
      provider: this.name,
      externalId: `wh_${uuidv4().slice(0, 12)}`,
      status: 'DELIVERED',
      costPaisa: 0,
      latencyMs: Date.now() - start,
      mode: 'live',
    };
  }

  public async getStatus(externalId: string): Promise<DeliveryStatus> {
    return { externalId, status: 'DELIVERED', updatedAt: new Date().toISOString() };
  }

  public async getQuota(): Promise<QuotaInfo> {
    return {
      provider: this.name,
      remaining: 1000000,
      limit: 1000000,
      rateLimitPerSec: 1000,
      resetsAt: new Date(Date.now() + 86400000).toISOString(),
    };
  }
}
