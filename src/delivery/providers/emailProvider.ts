import nodemailer, { Transporter } from 'nodemailer';
import { v4 as uuidv4 } from 'uuid';
import { getEnv } from '../../config/env';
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

export class NodemailerEmailProvider implements DeliveryProvider {
  public readonly name = 'nodemailer_ethereal';
  public readonly channel = 'email' as const;
  public readonly priorityOrder = 1;
  public readonly defaultCostPaisa = 2;

  private transporter: Transporter | null = null;

  public getEffectiveMode(): ProviderEffectiveMode {
    const env = getEnv();
    return resolveProviderEffectiveMode(Boolean(env.SMTP_HOST && env.SMTP_USER && env.SMTP_PASS));
  }

  public async validateRecipient(address: string): Promise<ValidationResult> {
    const valid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address.trim());
    return valid ? { valid: true } : { valid: false, reason: 'Invalid email address' };
  }

  private async getTransporter(): Promise<Transporter> {
    if (this.transporter) {
      return this.transporter;
    }
    const env = getEnv();
    this.transporter = nodemailer.createTransport({
      host: env.SMTP_HOST,
      port: env.SMTP_PORT,
      secure: env.SMTP_PORT === 465,
      auth: {
        user: env.SMTP_USER,
        pass: env.SMTP_PASS,
      },
    });
    return this.transporter;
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
        errorMessage: 'SMTP credentials missing in strict production mode',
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
        errorCode: 'INVALID_EMAIL',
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
        externalId: `email_mock_${uuidv4().slice(0, 12)}`,
        status: 'SENT',
        costPaisa: this.defaultCostPaisa,
        latencyMs: Date.now() - start,
        mode,
      };
    }

    const env = getEnv();
    const transporter = await this.getTransporter();
    const info = await transporter.sendMail({
      from: env.SMTP_FROM,
      to: notification.recipient,
      subject: notification.subject ?? `Zetheta Wealth Notification (${notification.eventType})`,
      text: notification.body,
      html: notification.html,
      headers: {
        'X-Correlation-ID': notification.correlationId,
        'X-Notification-ID': notification.notificationId,
      },
    });

    const previewUrl = nodemailer.getTestMessageUrl(info) || undefined;
    return {
      success: true,
      provider: this.name,
      externalId: info.messageId || `email_${uuidv4().slice(0, 12)}`,
      status: 'SENT',
      costPaisa: this.defaultCostPaisa,
      latencyMs: Date.now() - start,
      previewUrl,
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
      remaining: 250000,
      limit: 250000,
      rateLimitPerSec: 1000,
      resetsAt: new Date(Date.now() + 86400000).toISOString(),
    };
  }
}
