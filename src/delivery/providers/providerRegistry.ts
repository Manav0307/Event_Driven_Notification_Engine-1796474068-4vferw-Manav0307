import type { NotificationChannel } from '../../database/models/types';
import { ApnsPushProvider, FcmPushProvider } from './fcmProvider';
import { NodemailerEmailProvider } from './emailProvider';
import { SocketIoInAppProvider } from './inAppProvider';
import { IvrCallProvider, WebhookProvider } from './ivrAndWebhookProviders';
import { Msg91SmsProvider } from './msg91Provider';
import { TwilioSmsProvider } from './twilioProvider';
import type { DeliveryProvider, ProviderEffectiveMode } from './types';
import { WhatsAppCloudProvider } from './whatsappProvider';
import { WhatsAppTierManager } from './whatsappTierManager';

export class ProviderRegistry {
  private readonly providers = new Map<string, DeliveryProvider>();
  public readonly inAppProvider: SocketIoInAppProvider;

  constructor(customProviders?: DeliveryProvider[], whatsAppTierManager?: WhatsAppTierManager) {
    this.inAppProvider = new SocketIoInAppProvider();
    const defaults: DeliveryProvider[] = customProviders ?? [
      new Msg91SmsProvider(),
      new TwilioSmsProvider(),
      new NodemailerEmailProvider(),
      new FcmPushProvider(),
      new ApnsPushProvider(),
      new WhatsAppCloudProvider(whatsAppTierManager),
      this.inAppProvider,
      new IvrCallProvider(),
      new WebhookProvider(),
    ];

    for (const provider of defaults) {
      this.providers.set(provider.name, provider);
    }
  }

  public getByName(name: string): DeliveryProvider | undefined {
    return this.providers.get(name);
  }

  public getProvidersForChannel(channel: NotificationChannel): DeliveryProvider[] {
    return Array.from(this.providers.values())
      .filter((p) => p.channel === channel && p.getEffectiveMode() !== 'disabled')
      .sort((a, b) => a.priorityOrder - b.priorityOrder);
  }

  public getAllProviders(): DeliveryProvider[] {
    return Array.from(this.providers.values());
  }

  public getStatusSummary(): Array<{
    name: string;
    channel: NotificationChannel;
    mode: ProviderEffectiveMode;
    priorityOrder: number;
  }> {
    return Array.from(this.providers.values()).map((p) => ({
      name: p.name,
      channel: p.channel,
      mode: p.getEffectiveMode(),
      priorityOrder: p.priorityOrder,
    }));
  }
}
