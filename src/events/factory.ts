import { v4 as uuidv4 } from 'uuid';
import type { EventCode } from './taxonomy';
import type { EventPayloadMap, IngestEventInput } from './models/event.types';

function futureIso(hoursAhead = 2): string {
  return new Date(Date.now() + hoursAhead * 3600_000).toISOString();
}

export function buildSamplePayload<T extends EventCode>(code: T): EventPayloadMap[T] {
  const samples: { [K in EventCode]: () => EventPayloadMap[K] } = {
    'TXNX-001': () => ({
      stock_name: 'RELIANCE',
      qty: 10,
      price: 2540.5,
      total: 25405,
      order_id: 'ORD-1001',
      portfolio_impact: '+1.2%',
      portfolio_value: 1250000,
    }),
    'TXNX-002': () => ({
      stock_name: 'TCS',
      qty: 5,
      price: 3920,
      pnl: 4600,
      tax_implication: 'STCG 20%',
      order_id: 'ORD-1002',
    }),
    'TXNX-003': () => ({
      stock_name: 'INFY',
      reason_code: 'INSUFFICIENT_FUNDS',
      alternative_action: 'Add funds via UPI to retry order',
      support_link: 'https://wealthbridge.test/support/orders',
    }),
    'TXNX-004': () => ({
      company: 'HDFC Bank',
      amount: 1950,
      record_date: '2026-12-01',
      bank_account: 'XXXX4321',
    }),
    'TXNX-005': () => ({
      amount: 50000,
      source: 'UPI',
      available_balance: 145000,
    }),
    'RISK-001': () => ({
      shortfall_amount: 125000,
      current_margin: 375000,
      required_margin: 500000,
      deadline: futureIso(1),
      affected_positions: [
        { symbol: 'RELIANCE', qty: 500, current_value: 620000 },
        { symbol: 'INFY', qty: 200, current_value: 340000 },
      ],
      auto_square_off_time: futureIso(2),
    }),
    'RISK-002': () => ({
      shortfall_amount: 45000,
      action_required: 'Deposit margin immediately to avoid liquidation',
      auto_square_off_time: futureIso(1),
    }),
    'RISK-003': () => ({
      positions_closed: [{ symbol: 'RELIANCE', qty: 100 }],
      pnl_impact: -12400,
      remaining_positions: 3,
    }),
    'RISK-004': () => ({
      risk_metric_breached: 'Portfolio Beta > 1.8',
      affected_holdings: ['ADANIENT', 'TATAMOTORS'],
      suggestion: 'Rebalance 10% into large-cap debt or index funds',
    }),
    'RISK-005': () => ({
      over_concentrated_sector: 'Information Technology',
      allocation_pct: 48.5,
    }),
    'SIPX-001': () => ({
      fund_name: 'Nifty 50 Index Direct Growth',
      amount: 10000,
      due_date: '2026-12-07',
      bank_balance_status: 'Sufficient',
    }),
    'SIPX-002': () => ({
      fund_name: 'Parag Parikh Flexi Cap Direct',
      units_allotted: 124.53,
      nav: 80.3,
      total_investment: 10000,
    }),
    'SIPX-003': () => ({
      fund_name: 'SBI Small Cap Direct',
      reason: 'NACH Mandate Pending',
      retry_date: '2026-12-06',
      action_required: 'Approve e-mandate in bank app',
    }),
    'SIPX-004': () => ({
      current_amount: 10000,
      suggested_increase: 1500,
      goal_impact: 'Reach retirement corpus 14 months earlier',
    }),
    'SIPX-005': () => ({
      goal_name: 'House Downpayment',
      percent_complete: 75,
      projected_completion: '2027-08-01',
    }),
    'MKTX-001': () => ({
      stock_name: 'ITC',
      target_price: 500,
      current_price: 502.4,
      direction: 'ABOVE',
    }),
    'MKTX-002': () => ({
      stock_name: 'NIFTY50',
      circuit_level: '10% Lower Circuit',
      trading_halt_duration: '45 minutes',
    }),
    'MKTX-003': () => ({
      market_session: 'OPEN',
      index_levels: 'NIFTY 24,180 | SENSEX 79,850',
      overnight_change_pct: 0.45,
    }),
    'MKTX-004': () => ({
      stock_name: 'TRENT',
      milestone_type: '52W_HIGH',
      milestone_price: 6890,
      holding_status: 'In Portfolio (20 shares)',
    }),
    'MKTX-005': () => ({
      company: 'TCS',
      announcement_date: '2026-12-10',
      expected_eps: 34.5,
      historical_eps: 31.2,
    }),
    'REGX-001': () => ({
      expiry_date: '2027-01-03',
      documents_needed: ['PAN', 'Aadhaar e-Sign'],
      submission_link: 'https://wealthbridge.test/kyc/renew',
    }),
    'REGX-002': () => ({
      nominee_status: 'NOT_ADDED',
      deadline: '2026-12-31',
      update_link: 'https://wealthbridge.test/profile/nominee',
    }),
    'REGX-003': () => ({
      trade_date: '2026-12-04',
      pdf_attachment_url: 'https://wealthbridge.test/contracts/20261204.pdf',
      trade_summary: '2 equity trades totaling Rs 45,405',
    }),
    'REGX-004': () => ({
      period: 'Q3 FY26',
      download_link: 'https://wealthbridge.test/tax/q3-fy26',
      key_figures: 'STCG: Rs 12,400 | LTCG: Rs 0',
    }),
    'REGX-005': () => ({
      change_summary: 'SEBI revised T+0 optional settlement norms',
      user_impact: 'Instant settlement available for eligible scrips',
      effective_date: '2027-01-01',
    }),
  };

  return samples[code]();
}

export function createTestEvent<T extends EventCode>(
  eventType: T,
  overrides: Partial<IngestEventInput<T>> = {},
): IngestEventInput<T> {
  return {
    event_type: eventType,
    event_id: `EVT-${uuidv4().slice(0, 12)}`,
    source_system: 'test_factory',
    timestamp: new Date().toISOString(),
    user_id: 'usr_a1b2c3d4-e5f6-7890-abcd-ef1234567890',
    payload: buildSamplePayload(eventType),
    ...overrides,
  };
}
