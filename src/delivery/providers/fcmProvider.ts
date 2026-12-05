import crypto from 'crypto';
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

export class FcmPushProvider implements DeliveryProvider {
  public readonly name = 'fcm';
  public readonly channel = 'push' as const;
  public readonly priorityOrder = 1;
  public readonly defaultCostPaisa = 0;

  public getEffectiveMode(): ProviderEffectiveMode {
    const env = getEnv();
    return resolveProviderEffectiveMode(
      Boolean(env.FCM_PROJECT_ID && env.FCM_CLIENT_EMAIL && env.FCM_PRIVATE_KEY),
    );
  }

  public async validateRecipient(address: string): Promise<ValidationResult> {
    const valid = address.trim().length >= 8;
    return valid
      ? { valid: true }
      : { valid: false, reason: 'Invalid FCM device registration token' };
  }

  private async fetchAccessToken(): Promise<string> {
    const env = getEnv();
    const now = Math.floor(Date.now() / 1000);
    const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
    const claim = Buffer.from(
      JSON.stringify({
        iss: env.FCM_CLIENT_EMAIL,
        scope: 'https://www.googleapis.com/auth/firebase.messaging',
        aud: 'https://oauth2.googleapis.com/token',
        iat: now,
        exp: now + 3600,
      }),
    ).toString('base64url');

    const sign = crypto.createSign('RSA-SHA256');
    sign.update(`${header}.${claim}`);
    const signature = sign.sign(env.FCM_PRIVATE_KEY.replace(/\\n/g, '\n'), 'base64url');

    const res = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
        assertion: `${header}.${claim}.${signature}`,
      }).toString(),
    });
    if (!res.ok) {
      throw new TransientError(`Failed to fetch FCM OAuth token: HTTP ${res.status}`);
    }
    const json = (await res.json()) as { access_token: string };
    return json.access_token;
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
        errorMessage: 'FCM credentials missing in strict production mode',
        costPaisa: 0,
        latencyMs: Date.now() - start,
        mode,
      };
    }

    const check = await this.validateRecipient(notification.recipient);
    if (!check.valid) {
      return {
        success: false,
        provider: this.name,
        status: 'FAILED',
        failureType: 'PERMANENT',
        errorCode: 'INVALID_TOKEN',
        errorMessage: check.reason,
        costPaisa: 0,
        latencyMs: Date.now() - start,
        mode,
      };
    }

    if (mode === 'mock') {
      return {
        success: true,
        provider: this.name,
        externalId: `fcm_mock_${uuidv4().slice(0, 12)}`,
        status: 'DELIVERED',
        costPaisa: 0,
        latencyMs: Date.now() - start,
        mode,
      };
    }

    const env = getEnv();
    const accessToken = await this.fetchAccessToken();
    const response = await fetch(
      `https://fcm.googleapis.com/v1/projects/${env.FCM_PROJECT_ID}/messages:send`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          message: {
            token: notification.recipient,
            notification: {
              title: notification.title ?? 'Zetheta Wealth',
              body: notification.body,
            },
            data: notification.data ?? {},
          },
        }),
      },
    );

    if (response.status >= 500 || response.status === 429) {
      throw new TransientError(`FCM transient HTTP ${response.status}`);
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

    const data = (await response.json()) as { name?: string };
    return {
      success: true,
      provider: this.name,
      externalId: data.name ?? `fcm_${uuidv4().slice(0, 12)}`,
      status: 'SENT',
      costPaisa: 0,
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
      remaining: 1000000,
      limit: 1000000,
      rateLimitPerSec: 2000,
      resetsAt: new Date(Date.now() + 86400000).toISOString(),
    };
  }
}

export class ApnsPushProvider implements DeliveryProvider {
  public readonly name = 'apns';
  public readonly channel = 'push' as const;
  public readonly priorityOrder = 2;
  public readonly defaultCostPaisa = 0;

  public getEffectiveMode(): ProviderEffectiveMode {
    return resolveProviderEffectiveMode(false);
  }

  public async validateRecipient(address: string): Promise<ValidationResult> {
    return address.trim().length >= 8
      ? { valid: true }
      : { valid: false, reason: 'Invalid APNS token' };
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
        costPaisa: 0,
        latencyMs: Date.now() - start,
        mode,
      };
    }
    const check = await this.validateRecipient(notification.recipient);
    if (!check.valid) {
      return {
        success: false,
        provider: this.name,
        status: 'FAILED',
        failureType: 'PERMANENT',
        errorCode: 'INVALID_TOKEN',
        errorMessage: check.reason,
        costPaisa: 0,
        latencyMs: Date.now() - start,
        mode,
      };
    }
    return {
      success: true,
      provider: this.name,
      externalId: `apns_mock_${uuidv4().slice(0, 12)}`,
      status: 'DELIVERED',
      costPaisa: 0,
      latencyMs: Date.now() - start,
      mode,
    };
  }

  public async getStatus(externalId: string): Promise<DeliveryStatus> {
    return { externalId, status: 'DELIVERED', updatedAt: new Date().toISOString() };
  }

  public async getQuota(): Promise<QuotaInfo> {
    return {
      provider: this.name,
      remaining: 500000,
      limit: 500000,
      rateLimitPerSec: 1500,
      resetsAt: new Date(Date.now() + 86400000).toISOString(),
    };
  }
}
