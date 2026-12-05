import type { Server as SocketIOServer } from 'socket.io';
import { v4 as uuidv4 } from 'uuid';
import {
  DeliveryProvider,
  DeliveryResult,
  DeliveryStatus,
  PreparedNotification,
  ProviderEffectiveMode,
  QuotaInfo,
  ValidationResult,
} from './types';

export class SocketIoInAppProvider implements DeliveryProvider {
  public readonly name = 'socketio_inapp';
  public readonly channel = 'in_app' as const;
  public readonly priorityOrder = 1;
  public readonly defaultCostPaisa = 0;

  private io: SocketIOServer | null = null;

  public attachSocketServer(io: SocketIOServer): void {
    this.io = io;
  }

  public getEffectiveMode(): ProviderEffectiveMode {
    // In-app WebSockets run natively inside the app server with zero external credentials
    return 'live';
  }

  public async validateRecipient(address: string): Promise<ValidationResult> {
    return address.trim().length > 0
      ? { valid: true }
      : { valid: false, reason: 'User ID required for in-app delivery' };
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
        errorCode: 'INVALID_USER_ID',
        errorMessage: check.reason,
        costPaisa: 0,
        latencyMs: Date.now() - start,
        mode: 'live',
      };
    }

    if (this.io) {
      this.io.to(`user:${notification.userId}`).emit('notification', {
        notification_id: notification.notificationId,
        event_type: notification.eventType,
        title: notification.title,
        body: notification.body,
        data: notification.data,
        timestamp: new Date().toISOString(),
      });
    }

    return {
      success: true,
      provider: this.name,
      externalId: `inapp_${uuidv4().slice(0, 12)}`,
      status: 'DELIVERED',
      costPaisa: 0,
      latencyMs: Date.now() - start,
      mode: 'live',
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
      remaining: 10000000,
      limit: 10000000,
      rateLimitPerSec: 5000,
      resetsAt: new Date(Date.now() + 86400000).toISOString(),
    };
  }
}
