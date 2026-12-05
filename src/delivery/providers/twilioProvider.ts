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

export class TwilioSmsProvider implements DeliveryProvider {
  public readonly name = 'twilio';
  public readonly channel = 'sms' as const;
  public readonly priorityOrder = 2;
  public readonly defaultCostPaisa = 24;

  public getEffectiveMode(): ProviderEffectiveMode {
    const env = getEnv();
    return resolveProviderEffectiveMode(
      Boolean(env.TWILIO_ACCOUNT_SID && env.TWILIO_AUTH_TOKEN && env.TWILIO_FROM_NUMBER),
    );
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
        errorMessage: 'Twilio credentials missing in strict production mode',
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
        externalId: `SM_mock_${uuidv4().slice(0, 12)}`,
        status: 'SENT',
        costPaisa: this.defaultCostPaisa,
        latencyMs: Date.now() - start,
        mode,
      };
    }

    const env = getEnv();
    const authHeader = Buffer.from(`${env.TWILIO_ACCOUNT_SID}:${env.TWILIO_AUTH_TOKEN}`).toString(
      'base64',
    );
    const body = new URLSearchParams({
      To: notification.recipient,
      From: env.TWILIO_FROM_NUMBER,
      Body: notification.body,
    });

    const response = await fetch(
      `https://api.twilio.com/2010-04-01/Accounts/${env.TWILIO_ACCOUNT_SID}/Messages.json`,
      {
        method: 'POST',
        headers: {
          Authorization: `Basic ${authHeader}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: body.toString(),
      },
    );

    if (response.status >= 500 || response.status === 429) {
      throw new TransientError(`Twilio transient HTTP ${response.status}`);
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

    const data = (await response.json()) as { sid?: string };
    return {
      success: true,
      provider: this.name,
      externalId: data.sid ?? `SM_${uuidv4().slice(0, 12)}`,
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
      remaining: 50000,
      limit: 50000,
      rateLimitPerSec: 300,
      resetsAt: new Date(Date.now() + 86400000).toISOString(),
    };
  }
}
