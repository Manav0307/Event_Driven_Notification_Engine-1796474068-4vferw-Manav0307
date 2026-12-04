import { Knex } from 'knex';

function buildMonthlyPartitionSql(startDate: Date, monthsAhead: number): string[] {
  const statements: string[] = [];
  const baseYear = startDate.getUTCFullYear();
  const baseMonth = startDate.getUTCMonth();

  for (let i = -1; i <= monthsAhead; i++) {
    const from = new Date(Date.UTC(baseYear, baseMonth + i, 1, 0, 0, 0));
    const to = new Date(Date.UTC(baseYear, baseMonth + i + 1, 1, 0, 0, 0));
    const yyyy = from.getUTCFullYear();
    const mm = String(from.getUTCMonth() + 1).padStart(2, '0');
    const name = `notifications_y${yyyy}m${mm}`;
    statements.push(
      `CREATE TABLE IF NOT EXISTS ${name} PARTITION OF notifications FOR VALUES FROM ('${from.toISOString()}') TO ('${to.toISOString()}');`,
    );
  }
  statements.push(
    `CREATE TABLE IF NOT EXISTS notifications_default PARTITION OF notifications DEFAULT;`,
  );
  return statements;
}

export async function up(knex: Knex): Promise<void> {
  await knex.raw('CREATE EXTENSION IF NOT EXISTS pgcrypto;');

  await knex.raw(`
    CREATE TABLE IF NOT EXISTS users (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      external_user_id VARCHAR(64) UNIQUE NOT NULL,
      phone_encrypted TEXT NOT NULL,
      phone_hash VARCHAR(64) NOT NULL,
      email_encrypted TEXT NOT NULL,
      email_hash VARCHAR(64) NOT NULL,
      full_name VARCHAR(120) NOT NULL,
      preferred_language VARCHAR(10) NOT NULL DEFAULT 'en',
      timezone VARCHAR(64) NOT NULL DEFAULT 'Asia/Kolkata',
      segment VARCHAR(30) NOT NULL DEFAULT 'retail',
      quiet_hours_start VARCHAR(5) NOT NULL DEFAULT '21:00',
      quiet_hours_end VARCHAR(5) NOT NULL DEFAULT '08:00',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_users_phone_hash ON users(phone_hash);
    CREATE INDEX IF NOT EXISTS idx_users_email_hash ON users(email_hash);
  `);

  await knex.raw(`
    CREATE TABLE IF NOT EXISTS notifications (
      id UUID NOT NULL DEFAULT gen_random_uuid(),
      event_type VARCHAR(10) NOT NULL,
      event_id VARCHAR(100) NOT NULL,
      correlation_id UUID NOT NULL,
      user_id UUID NOT NULL REFERENCES users(id),
      channel VARCHAR(20) NOT NULL,
      priority INTEGER NOT NULL DEFAULT 5,
      status VARCHAR(20) NOT NULL DEFAULT 'CREATED',
      template_id VARCHAR(50) NOT NULL,
      template_version INTEGER NOT NULL,
      personalisation_data JSONB NOT NULL,
      rendered_content JSONB,
      provider VARCHAR(30),
      external_id VARCHAR(100),
      delivery_attempts INTEGER NOT NULL DEFAULT 0,
      max_retries INTEGER NOT NULL DEFAULT 3,
      next_retry_at TIMESTAMPTZ,
      delivered_at TIMESTAMPTZ,
      read_at TIMESTAMPTZ,
      failed_reason TEXT,
      cost_paisa INTEGER,
      metadata JSONB,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (id, created_at)
    ) PARTITION BY RANGE (created_at);
  `);

  const partitionSqls = buildMonthlyPartitionSql(new Date(), 6);
  for (const sql of partitionSqls) {
    await knex.raw(sql);
  }

  await knex.raw(`
    CREATE INDEX IF NOT EXISTS idx_notifications_user_status_channel
      ON notifications (user_id, status, channel);
    CREATE INDEX IF NOT EXISTS idx_notifications_worker_queue
      ON notifications (status) WHERE status IN ('QUEUED', 'RETRYING');
    CREATE INDEX IF NOT EXISTS idx_notifications_created_brin
      ON notifications USING BRIN (created_at);
    CREATE INDEX IF NOT EXISTS idx_notifications_personalisation_gin
      ON notifications USING GIN (personalisation_data);
    CREATE INDEX IF NOT EXISTS idx_notifications_event_created
      ON notifications (event_type, created_at);
  `);

  await knex.raw(`
    CREATE TABLE IF NOT EXISTS notification_state_log (
      id BIGSERIAL PRIMARY KEY,
      notification_id UUID NOT NULL,
      notification_created_at TIMESTAMPTZ,
      from_status VARCHAR(20),
      to_status VARCHAR(20) NOT NULL,
      actor VARCHAR(50) NOT NULL,
      metadata JSONB,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_nsl_notification ON notification_state_log(notification_id);
    CREATE INDEX IF NOT EXISTS idx_nsl_created ON notification_state_log(created_at);
  `);

  await knex.raw(`
    CREATE TABLE IF NOT EXISTS dead_letter_queue (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      notification_id UUID NOT NULL,
      notification_created_at TIMESTAMPTZ NOT NULL,
      original_event JSONB NOT NULL,
      failure_reason TEXT NOT NULL,
      failure_classification VARCHAR(30) NOT NULL DEFAULT 'TRANSIENT',
      retry_count INTEGER NOT NULL,
      last_error TEXT,
      resolved BOOLEAN NOT NULL DEFAULT FALSE,
      resolved_by VARCHAR(50),
      resolved_at TIMESTAMPTZ,
      resolution_action VARCHAR(50),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      FOREIGN KEY (notification_id, notification_created_at)
        REFERENCES notifications(id, created_at) ON DELETE CASCADE
    );
    CREATE INDEX IF NOT EXISTS idx_dlq_unresolved ON dead_letter_queue(resolved, created_at);
  `);

  await knex.raw(`
    CREATE TABLE IF NOT EXISTS user_preferences (
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      event_category VARCHAR(10) NOT NULL,
      event_type VARCHAR(10) NOT NULL DEFAULT '*',
      channel VARCHAR(20) NOT NULL,
      enabled BOOLEAN NOT NULL DEFAULT TRUE,
      quiet_hours_override BOOLEAN NOT NULL DEFAULT FALSE,
      digest_mode VARCHAR(20) NOT NULL DEFAULT 'immediate',
      priority_override INTEGER,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (user_id, event_category, event_type, channel)
    );
  `);

  await knex.raw(`
    CREATE TABLE IF NOT EXISTS templates (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      template_id VARCHAR(50) NOT NULL,
      event_type VARCHAR(10) NOT NULL,
      version INTEGER NOT NULL,
      classification VARCHAR(20) NOT NULL DEFAULT 'TRANSACTIONAL',
      ab_weight INTEGER NOT NULL DEFAULT 100,
      is_active BOOLEAN NOT NULL DEFAULT TRUE,
      schema_json JSONB NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (template_id, version)
    );
    CREATE INDEX IF NOT EXISTS idx_templates_event_active ON templates(event_type, is_active);
  `);

  await knex.raw(`
    CREATE TABLE IF NOT EXISTS delivery_providers (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      name VARCHAR(30) UNIQUE NOT NULL,
      channel VARCHAR(20) NOT NULL,
      priority_order INTEGER NOT NULL DEFAULT 1,
      is_active BOOLEAN NOT NULL DEFAULT TRUE,
      cost_paisa_default INTEGER NOT NULL DEFAULT 0,
      rate_limit_per_sec INTEGER NOT NULL DEFAULT 100,
      config JSONB NOT NULL DEFAULT '{}'::jsonb,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  await knex.raw(`
    CREATE TABLE IF NOT EXISTS dnd_registry (
      phone_hash VARCHAR(64) PRIMARY KEY,
      is_dnd_registered BOOLEAN NOT NULL DEFAULT TRUE,
      category_1_opted_in BOOLEAN NOT NULL DEFAULT FALSE,
      source VARCHAR(50) NOT NULL DEFAULT 'TRAI_SYNC',
      refreshed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  await knex.raw(`
    CREATE TABLE IF NOT EXISTS consent_records (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      channel VARCHAR(20) NOT NULL,
      event_category VARCHAR(10) NOT NULL DEFAULT '*',
      consent_type VARCHAR(30) NOT NULL,
      granted BOOLEAN NOT NULL,
      consent_text TEXT NOT NULL,
      ip_address VARCHAR(45),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS idx_consent_user_channel ON consent_records(user_id, channel, created_at DESC);
  `);
}

export async function down(knex: Knex): Promise<void> {
  await knex.raw(`
    DROP TABLE IF EXISTS consent_records CASCADE;
    DROP TABLE IF EXISTS dnd_registry CASCADE;
    DROP TABLE IF EXISTS delivery_providers CASCADE;
    DROP TABLE IF EXISTS templates CASCADE;
    DROP TABLE IF EXISTS user_preferences CASCADE;
    DROP TABLE IF EXISTS dead_letter_queue CASCADE;
    DROP TABLE IF EXISTS notification_state_log CASCADE;
    DROP TABLE IF EXISTS notifications CASCADE;
    DROP TABLE IF EXISTS users CASCADE;
  `);
}
