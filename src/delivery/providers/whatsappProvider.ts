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
import { WhatsAppTierManager } from './whatsappTierManager';

export class WhatsAppCloudProvider implements DeliveryProvider {
  public readonly name = 'whatsapp_cloud';
  public readonly channel = 'whatsapp' as const;
  public readonly priorityOrder = 1;
  public readonly defaultCostPaisa = 45;

  constructor(private readonly tierManager = new WhatsAppTierManager(null)) {}

  public getEffectiveMode(): ProviderEffectiveMode {
    const env = getEnv();
    return resolveProviderEffectiveMode(
      Boolean(env.WHATSAPP_PHONE_NUMBER_ID && env.WHATSAPP_ACCESS_TOKEN),
    );
  }

  public async validateRecipient(address: string): Promise<ValidationResult> {
    const valid = /^\+?[1-9]\d{9,14}$/.test(address.trim());
    return valid ? { valid: true } : { valid: false, reason: 'Invalid WhatsApp phone number' };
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
        errorMessage: 'WhatsApp Cloud credentials missing in strict production mode',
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
        errorCode: 'INVALID_WHATSAPP_NUMBER',
        errorMessage: check.reason,
        costPaisa: 0,
        latencyMs: Date.now() - start,
        mode,
      };
    }

    const tierCheck = await this.tierManager.checkAndConsume({
      userId: notification.userId,
      templateName: notification.whatsappTemplate ?? 'generic_alert_v1',
    });
    if (!tierCheck.allowed) {
      return {
        success: false,
        provider: this.name,
        status: 'FAILED',
        failureType: 'TRANSIENT',
        errorCode: tierCheck.reason ?? 'WHATSAPP_THROTTLED',
        errorMessage: `WhatsApp throttled (${tierCheck.reason}, tier=${tierCheck.tier}, quality=${tierCheck.qualityRating})`,
        costPaisa: 0,
        latencyMs: Date.now() - start,
        mode,
      };
    }

    if (mode === 'mock') {
      return {
        success: true,
        provider: this.name,
        externalId: `wamid.mock.${uuidv4().slice(0, 12)}`,
        status: 'SENT',
        costPaisa: this.defaultCostPaisa,
        latencyMs: Date.now() - start,
        mode,
      };
    }

    const env = getEnv();
    const response = await fetch(
      `https://graph.facebook.com/v19.0/${env.WHATSAPP_PHONE_NUMBER_ID}/messages`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${env.WHATSAPP_ACCESS_TOKEN}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          messaging_product: 'whatsapp',
          to: notification.recipient.replace(/^\+/, ''),
          type: 'template',
          template: {
            name: notification.whatsappTemplate ?? 'generic_alert_v1',
            language: { code: 'en' },
            components: [
              {
                type: 'body',
                parameters: (notification.whatsappParameters ?? [notification.body]).map(
                  (text) => ({
                    type: 'text',
                    text,
                  }),
                ),
              },
            ],
          },
        }),
      },
    );

    if (response.status >= 500 || response.status === 429) {
      throw new TransientError(`WhatsApp Cloud transient HTTP ${response.status}`);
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

    const data = (await response.json()) as { messages?: Array<{ id: string }> };
    return {
      success: true,
      provider: this.name,
      externalId: data.messages?.[0]?.id ?? `wamid.${uuidv4().slice(0, 12)}`,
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
    // Enforces Paytm Money lesson (Section C2): Tier 1-4 daily limit & 80 msg/s throughput ceiling
    const dailyLimit = this.tierManager.getDailyUniqueUserLimit();
    const rateLimitPerSec = getEnv().WHATSAPP_RATE_LIMIT_PER_SEC;
    return {
      provider: this.name,
      remaining: dailyLimit,
      limit: dailyLimit,
      rateLimitPerSec,
      resetsAt: new Date(Date.now() + 86400000).toISOString(),
    };
  }
}
