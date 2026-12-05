import fs from 'fs';
import path from 'path';
import type { EventCode } from '../../events/taxonomy';
import { getEventDefinition } from '../../events/taxonomy';
import type { DndClassification, SupportedLocale } from '../../database/models/types';
import { ValidationError } from '../../utils/errors';

export interface EventLocaleCopy {
  sms?: string;
  email_subject?: string;
  email_body?: string;
  push_title?: string;
  push_body?: string;
  whatsapp_template?: string;
  in_app_title?: string;
  in_app_body?: string;
}

export interface LocaleBundle {
  locale: SupportedLocale;
  app_name: string;
  events: Partial<Record<EventCode, EventLocaleCopy>>;
}

export type TemplateReviewStatus = 'APPROVED' | 'PENDING_REVIEW';

export interface TemplateDefinition {
  template_id: string;
  event_type: EventCode;
  version: number;
  ab_weight: number;
  sender_id: string;
  max_sms_length: number;
  personalisation_fields: string[];
  classification: DndClassification;
  review_status: TemplateReviewStatus;
}

const SUPPORTED_LOCALES: SupportedLocale[] = ['en', 'hi', 'mr', 'ta', 'te'];

export class TemplateRegistry {
  private readonly locales = new Map<SupportedLocale, LocaleBundle>();
  private readonly definitions = new Map<EventCode, TemplateDefinition[]>();

  constructor(localesDir = path.resolve(__dirname, '../locales')) {
    this.loadLocales(localesDir);
    this.buildDefaultDefinitions();
  }

  private loadLocales(localesDir: string): void {
    for (const locale of SUPPORTED_LOCALES) {
      const filePath = path.join(localesDir, `${locale}.json`);
      if (fs.existsSync(filePath)) {
        const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as LocaleBundle;
        this.locales.set(locale, parsed);
      }
    }
  }

  private buildDefaultDefinitions(): void {
    const enBundle = this.locales.get('en');
    if (!enBundle) {
      throw new Error('Default English locale bundle (en.json) is required');
    }

    for (const code of Object.keys(enBundle.events) as EventCode[]) {
      const tax = getEventDefinition(code);
      const versions: TemplateDefinition[] = [
        {
          template_id: `${code}-v1`,
          event_type: code,
          version: 1,
          ab_weight: code === 'RISK-001' || code === 'TXNX-001' ? 50 : 100,
          sender_id: 'ZTHETA',
          max_sms_length: 160,
          personalisation_fields: tax.personalisation_fields,
          classification: tax.dnd_classification,
          review_status: 'APPROVED',
        },
      ];

      // Enable A/B variant v2 on key high-volume events
      if (code === 'RISK-001' || code === 'TXNX-001') {
        versions.push({
          template_id: `${code}-v2`,
          event_type: code,
          version: 2,
          ab_weight: 50,
          sender_id: 'ZTHETA',
          max_sms_length: 160,
          personalisation_fields: tax.personalisation_fields,
          classification: tax.dnd_classification,
          review_status: 'APPROVED',
        });
      }

      this.definitions.set(code, versions);
    }
  }

  /**
   * Selects a template version using deterministic weighted A/B assignment.
   */
  public selectTemplateVersion(eventType: EventCode, seedKey?: string): TemplateDefinition {
    const variants = this.definitions.get(eventType);
    if (!variants || variants.length === 0) {
      throw new Error(`No template definitions registered for ${eventType}`);
    }
    if (variants.length === 1 || !seedKey) {
      return variants[0]!;
    }

    const totalWeight = variants.reduce((sum, v) => sum + v.ab_weight, 0);
    let hash = 0;
    for (let i = 0; i < seedKey.length; i++) {
      hash = (hash * 31 + seedKey.charCodeAt(i)) % 1000003;
    }
    let bucket = hash % totalWeight;
    for (const variant of variants) {
      if (bucket < variant.ab_weight) {
        return variant;
      }
      bucket -= variant.ab_weight;
    }
    return variants[0]!;
  }

  public getLocaleCopy(
    eventType: EventCode,
    locale: SupportedLocale,
  ): { copy: EventLocaleCopy; resolvedLocale: SupportedLocale; appName: string } {
    const enBundle = this.locales.get('en')!;
    const enCopy = enBundle.events[eventType] ?? {};
    const requestedBundle = this.locales.get(locale);
    const requestedCopy = requestedBundle?.events[eventType] ?? {};

    return {
      copy: { ...enCopy, ...requestedCopy },
      resolvedLocale: requestedBundle?.events[eventType] ? locale : 'en',
      appName: requestedBundle?.app_name ?? enBundle.app_name,
    };
  }

  /**
   * Registers or overrides template definitions (Section C3.3 Governance).
   */
  public registerCustomTemplate(definition: TemplateDefinition): void {
    const existing = this.definitions.get(definition.event_type) ?? [];
    const filtered = existing.filter((d) => d.template_id !== definition.template_id);
    filtered.unshift(definition);
    this.definitions.set(definition.event_type, filtered);
  }

  public approveTemplate(templateId: string): boolean {
    for (const versions of this.definitions.values()) {
      const found = versions.find((v) => v.template_id === templateId);
      if (found) {
        found.review_status = 'APPROVED';
        return true;
      }
    }
    return false;
  }

  /**
   * Blocks dispatch of unapproved PROMOTIONAL or PENDING_REVIEW templates (Section C3.3).
   */
  public assertTemplateApprovedForDispatch(definition: TemplateDefinition): void {
    if (definition.review_status !== 'APPROVED') {
      throw new ValidationError(
        `Template ${definition.template_id} (${definition.classification}) is PENDING_REVIEW and blocked from live dispatch`,
        [{ field: 'template_id', error: `review_status=${definition.review_status}` }],
      );
    }
  }
}
