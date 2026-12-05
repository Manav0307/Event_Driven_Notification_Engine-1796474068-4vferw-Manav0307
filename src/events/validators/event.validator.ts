import { z } from 'zod';
import type { EventCode } from '../taxonomy';
import { ValidationError, ValidationFieldError } from '../../utils/errors';

const positiveNum = z.number().finite().positive('must be a positive number');
const nonNegativeNum = z.number().finite().min(0);
const isoDateTime = z.string().datetime({ message: 'must be a valid ISO 8601 timestamp' });
const futureIsoDateTime = isoDateTime.refine(
  (val) => new Date(val).getTime() > Date.now(),
  { message: 'must be a future timestamp' },
);

export const payloadSchemas: Record<EventCode, z.ZodTypeAny> = {
  'TXNX-001': z
    .object({
      stock_name: z.string().min(1).max(60),
      qty: positiveNum,
      price: positiveNum,
      total: positiveNum,
      order_id: z.string().min(1).max(64).optional(),
      portfolio_impact: z.string().max(120).optional(),
      portfolio_value: nonNegativeNum.optional(),
    })
    .strict(),
  'TXNX-002': z
    .object({
      stock_name: z.string().min(1).max(60),
      qty: positiveNum,
      price: positiveNum,
      pnl: z.number().finite(),
      tax_implication: z.string().max(120).optional(),
      order_id: z.string().min(1).max(64).optional(),
    })
    .strict(),
  'TXNX-003': z
    .object({
      stock_name: z.string().min(1).max(60),
      reason_code: z.string().min(1).max(50),
      alternative_action: z.string().min(1).max(200),
      support_link: z.string().url(),
    })
    .strict(),
  'TXNX-004': z
    .object({
      company: z.string().min(1).max(100),
      amount: positiveNum,
      record_date: z.string().min(1),
      bank_account: z.string().min(4).max(32),
    })
    .strict(),
  'TXNX-005': z
    .object({
      amount: positiveNum,
      source: z.string().min(1).max(60),
      available_balance: nonNegativeNum,
    })
    .strict(),
  'RISK-001': z
    .object({
      shortfall_amount: positiveNum,
      current_margin: nonNegativeNum,
      required_margin: positiveNum,
      deadline: futureIsoDateTime,
      affected_positions: z
        .array(
          z
            .object({
              symbol: z.string().min(1),
              qty: positiveNum,
              current_value: nonNegativeNum,
            })
            .strict(),
        )
        .optional(),
      auto_square_off_time: isoDateTime,
    })
    .strict(),
  'RISK-002': z
    .object({
      shortfall_amount: positiveNum,
      action_required: z.string().min(1).max(200),
      auto_square_off_time: isoDateTime,
    })
    .strict(),
  'RISK-003': z
    .object({
      positions_closed: z
        .array(z.object({ symbol: z.string().min(1), qty: positiveNum }).strict())
        .min(1),
      pnl_impact: z.number().finite(),
      remaining_positions: z.number().int().min(0),
    })
    .strict(),
  'RISK-004': z
    .object({
      risk_metric_breached: z.string().min(1).max(100),
      affected_holdings: z.array(z.string().min(1)).min(1),
      suggestion: z.string().min(1).max(300),
    })
    .strict(),
  'RISK-005': z
    .object({
      over_concentrated_sector: z.string().min(1).max(80),
      allocation_pct: z.number().finite().gt(0).lte(100),
    })
    .strict(),
  'SIPX-001': z
    .object({
      fund_name: z.string().min(1).max(120),
      amount: positiveNum,
      due_date: z.string().min(1),
      bank_balance_status: z.string().min(1).max(60),
    })
    .strict(),
  'SIPX-002': z
    .object({
      fund_name: z.string().min(1).max(120),
      units_allotted: positiveNum,
      nav: positiveNum,
      total_investment: positiveNum,
    })
    .strict(),
  'SIPX-003': z
    .object({
      fund_name: z.string().min(1).max(120),
      reason: z.string().min(1).max(120),
      retry_date: z.string().min(1),
      action_required: z.string().min(1).max(200),
    })
    .strict(),
  'SIPX-004': z
    .object({
      current_amount: positiveNum,
      suggested_increase: positiveNum,
      goal_impact: z.string().min(1).max(200),
    })
    .strict(),
  'SIPX-005': z
    .object({
      goal_name: z.string().min(1).max(100),
      percent_complete: z.number().finite().gt(0).lte(100),
      projected_completion: z.string().min(1),
    })
    .strict(),
  'MKTX-001': z
    .object({
      stock_name: z.string().min(1).max(60),
      target_price: positiveNum,
      current_price: positiveNum,
      direction: z.enum(['ABOVE', 'BELOW']),
    })
    .strict(),
  'MKTX-002': z
    .object({
      stock_name: z.string().min(1).max(60),
      circuit_level: z.string().min(1).max(40),
      trading_halt_duration: z.string().min(1).max(40),
    })
    .strict(),
  'MKTX-003': z
    .object({
      market_session: z.enum(['OPEN', 'CLOSE']),
      index_levels: z.string().min(1).max(120),
      overnight_change_pct: z.number().finite(),
    })
    .strict(),
  'MKTX-004': z
    .object({
      stock_name: z.string().min(1).max(60),
      milestone_type: z.enum(['52W_HIGH', '52W_LOW']),
      milestone_price: positiveNum,
      holding_status: z.string().min(1).max(60),
    })
    .strict(),
  'MKTX-005': z
    .object({
      company: z.string().min(1).max(100),
      announcement_date: z.string().min(1),
      expected_eps: z.number().finite(),
      historical_eps: z.number().finite(),
    })
    .strict(),
  'REGX-001': z
    .object({
      expiry_date: z.string().min(1),
      documents_needed: z.array(z.string().min(1)).min(1),
      submission_link: z.string().url(),
    })
    .strict(),
  'REGX-002': z
    .object({
      nominee_status: z.string().min(1).max(60),
      deadline: z.string().min(1),
      update_link: z.string().url(),
    })
    .strict(),
  'REGX-003': z
    .object({
      trade_date: z.string().min(1),
      pdf_attachment_url: z.string().url(),
      trade_summary: z.string().min(1).max(300),
    })
    .strict(),
  'REGX-004': z
    .object({
      period: z.string().min(1).max(40),
      download_link: z.string().url(),
      key_figures: z.string().min(1).max(300),
    })
    .strict(),
  'REGX-005': z
    .object({
      change_summary: z.string().min(1).max(400),
      user_impact: z.string().min(1).max(300),
      effective_date: z.string().min(1),
    })
    .strict(),
};

const ALL_EVENT_CODES = Object.keys(payloadSchemas) as [EventCode, ...EventCode[]];

export const baseEventEnvelopeSchema = z
  .object({
    event_type: z.enum(ALL_EVENT_CODES),
    event_id: z.string().min(3).max(100),
    source_system: z.string().min(1).max(60),
    timestamp: isoDateTime,
    priority: z.number().int().min(1).max(5).optional(),
    user_id: z.string().min(1).max(64),
    payload: z.record(z.unknown()),
    idempotency_key: z.string().min(3).max(160).optional(),
  })
  .strict();

export type ValidatedEventEnvelope = z.infer<typeof baseEventEnvelopeSchema>;

function formatZodIssues(issues: z.ZodIssue[], prefix = ''): ValidationFieldError[] {
  return issues.map((issue) => {
    const joined = [...(prefix ? [prefix] : []), ...issue.path.map(String)].join('.');
    return {
      field: joined || 'body',
      error: issue.message,
    };
  });
}

/**
 * Validates both the event envelope and the event_type-specific payload strictly.
 * Rejects any unexpected fields (no allowUnknown) per Section A10.1B.
 */
export function validateIngestEvent(
  input: unknown,
  options: { allowHistoricalDeadlines?: boolean } = {},
): ValidatedEventEnvelope {
  const envelopeResult = baseEventEnvelopeSchema.safeParse(input);
  if (!envelopeResult.success) {
    throw new ValidationError(
      'Event payload validation failed',
      formatZodIssues(envelopeResult.error.issues),
    );
  }

  const envelope = envelopeResult.data;
  let payloadToValidate = envelope.payload;

  // Historical CSV replay events carry past deadlines relative to event timestamp
  if (
    options.allowHistoricalDeadlines &&
    envelope.event_type === 'RISK-001' &&
    typeof payloadToValidate.deadline === 'string' &&
    !Number.isNaN(Date.parse(payloadToValidate.deadline))
  ) {
    payloadToValidate = {
      ...payloadToValidate,
      deadline: new Date(Date.now() + 3600_000).toISOString(),
    };
  }

  const payloadSchema = payloadSchemas[envelope.event_type];
  const payloadResult = payloadSchema.safeParse(payloadToValidate);
  if (!payloadResult.success) {
    throw new ValidationError(
      'Event payload validation failed',
      formatZodIssues(payloadResult.error.issues, 'payload'),
    );
  }

  return {
    ...envelope,
    payload:
      options.allowHistoricalDeadlines && envelope.event_type === 'RISK-001'
        ? envelope.payload
        : (payloadResult.data as Record<string, unknown>),
  };
}
