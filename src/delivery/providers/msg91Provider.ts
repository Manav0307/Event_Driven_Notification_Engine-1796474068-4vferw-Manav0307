import { v4 as uuidv4 } from 'uuid';
import { getEnv } from '../../config/env';
import { TransientError } from '../../utils/errors';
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

export class Msg91SmsProvider implements DeliveryProvider {
  public readonly name = 'msg91';
  public readonly channel = 'sms' as const;
  public readonly priorityOrder = 1;
  public readonly defaultCostPaisa = 18;

  public getEffectiveMode(): ProviderEffectiveMode {
    const env = getEnv();
    return resolveProviderEffectiveMode(Boolean(env.MSG91_AUTH_KEY));
  }

  public async validateRecipient(address: string): Promise<ValidationResult> {
    const valid = /^\+?[1-9]\d{9,14}$/.test(address.trim());
    return valid ? { valid: true } : { valid: false, reason: 'Invalid E.164 phone number' };
  }

  public async send(notification: PreparedNotification): Promise<DeliveryResult> {
    const start = Date.now();
    const mode = this.getEffectiveMode();
    if (mode === 'disabled') {
      return {
        success: false,
        provider: this.name,
        status: 'FAILED',
        failureType: 'CONFIGURATION_ERROR',
        errorCode: 'PROVIDER_DISABLED',
        errorMessage: 'MSG91 credentials missing in strict production mode',
        costPaisa: 0,
        latencyMs: Date.now() - start,
        mode,
      };
    }

    const recipientCheck = await this.validateRecipient(notification.recipient);
    if (!recipientCheck.valid) {
      return {
        success: false,
        provider: this.name,
        status: 'FAILED',
        failureType: 'PERMANENT',
        errorCode: 'INVALID_PHONE',
        errorMessage: recipientCheck.reason,
        costPaisa: 0,
        latencyMs: Date.now() - start,
        mode,
      };
    }

    if (mode === 'mock') {
      return {
        success: true,
        provider: this.name,
        externalId: `msg91_mock_${uuidv4().slice(0, 12)}`,
        status: 'SENT',
        costPaisa: this.defaultCostPaisa,
        latencyMs: Date.now() - start,
        mode,
      };
    }

    const env = getEnv();
    const response = await fetch('https://control.msg91.com/api/v5/flow/', {
      method: 'POST',
      headers: {
        authkey: env.MSG91_AUTH_KEY,
        'content-type': 'application/json',
        'x-correlation-id': notification.correlationId,
      },
      body: JSON.stringify({
        template_id: env.MSG91_TEMPLATE_ID || notification.eventType,
        sender: env.MSG91_SENDER_ID,
        short_url: '0',
        recipients: [
          {
            mobiles: notification.recipient.replace(/^\+/, ''),
            message: notification.body,
          },
        ],
      }),
    });

    if (response.status >= 500 || response.status === 429) {
      throw new TransientError(`MSG91 transient HTTP ${response.status}`);
    }
    if (!response.ok) {
      return {
        success: false,
        provider: this.name,
        status: 'FAILED',
        failureType: 'PERMANENT',
        errorCode: `HTTP_${response.status}`,
        errorMessage: await response.text(),
        costPaisa: 0,
        latencyMs: Date.now() - start,
        mode,
      };
    }

    const data = (await response.json()) as { request_id?: string };
    return {
      success: true,
      provider: this.name,
      externalId: data.request_id ?? `msg91_${uuidv4().slice(0, 12)}`,
      status: 'SENT',
      costPaisa: this.defaultCostPaisa,
      latencyMs: Date.now() - start,
      mode,
    };
  }

  public async getStatus(externalId: string): Promise<DeliveryStatus> {
    return {
      externalId,
      status: 'DELIVERED',
      updatedAt: new Date().toISOString(),
    };
  }

  public async getQuota(): Promise<QuotaInfo> {
    return {
      provider: this.name,
      remaining: 95000,
      limit: 100000,
      rateLimitPerSec: 500,
      resetsAt: new Date(Date.now() + 86400000).toISOString(),
    };
  }
}
