export type SupportedLocale = 'en' | 'hi' | 'mr' | 'ta' | 'te';
export type UserSegment = 'retail' | 'active_trader' | 'premium' | 'passive';
export type NotificationChannel =
  | 'sms'
  | 'email'
  | 'push'
  | 'whatsapp'
  | 'in_app'
  | 'ivr_call'
  | 'webhook';
export type DigestMode = 'immediate' | 'hourly' | 'daily' | 'none';
export type DndClassification = 'TRANSACTIONAL' | 'PROMOTIONAL';

export type NotificationStatus =
  | 'CREATED'
  | 'ENRICHED'
  | 'ROUTED'
  | 'QUEUED'
  | 'SENT'
  | 'DELIVERED'
  | 'READ'
  | 'CAPPED'
  | 'QUIET'
  | 'DND'
  | 'FAILED'
  | 'RETRYING'
  | 'DLQ'
  | 'BOUNCED';

export interface UserRecord {
  id: string;
  external_user_id: string;
  phone_encrypted: string;
  phone_hash: string;
  email_encrypted: string;
  email_hash: string;
  full_name: string;
  preferred_language: SupportedLocale;
  timezone: string;
  segment: UserSegment;
  quiet_hours_start: string;
  quiet_hours_end: string;
  created_at: Date;
  updated_at: Date;
}

export interface DecryptedUserContext {
  id: string;
  external_user_id: string;
  phone_number: string;
  email: string;
  phone_hash: string;
  email_hash: string;
  full_name: string;
  preferred_language: SupportedLocale;
  timezone: string;
  segment: UserSegment;
  quiet_hours_start: string;
  quiet_hours_end: string;
}

export interface NotificationRecord {
  id: string;
  event_type: string;
  event_id: string;
  correlation_id: string;
  user_id: string;
  channel: NotificationChannel;
  priority: number;
  status: NotificationStatus;
  template_id: string;
  template_version: number;
  personalisation_data: Record<string, unknown>;
  rendered_content: Record<string, unknown> | null;
  provider: string | null;
  external_id: string | null;
  delivery_attempts: number;
  max_retries: number;
  next_retry_at: Date | null;
  delivered_at: Date | null;
  read_at: Date | null;
  failed_reason: string | null;
  cost_paisa: number | null;
  metadata: Record<string, unknown> | null;
  created_at: Date;
  updated_at: Date;
}

export interface NotificationStateLogRecord {
  id: string;
  notification_id: string;
  notification_created_at: Date | null;
  from_status: NotificationStatus | null;
  to_status: NotificationStatus;
  actor: string;
  metadata: Record<string, unknown> | null;
  created_at: Date;
}

export interface UserPreferenceRecord {
  user_id: string;
  event_category: string;
  event_type: string;
  channel: NotificationChannel;
  enabled: boolean;
  quiet_hours_override: boolean;
  digest_mode: DigestMode;
  priority_override: number | null;
  created_at: Date;
  updated_at: Date;
}

export interface DndRegistryRecord {
  phone_hash: string;
  is_dnd_registered: boolean;
  category_1_opted_in: boolean;
  source: string;
  refreshed_at: Date;
}

export interface ConsentRecord {
  id: string;
  user_id: string;
  channel: NotificationChannel;
  event_category: string;
  consent_type: string;
  granted: boolean;
  consent_text: string;
  ip_address: string | null;
  created_at: Date;
}
