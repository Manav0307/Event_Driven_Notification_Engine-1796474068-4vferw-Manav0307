import type { EventCode } from '../taxonomy';

export interface Txnx001Payload {
  stock_name: string;
  qty: number;
  price: number;
  total: number;
  order_id?: string;
  portfolio_impact?: string;
  portfolio_value?: number;
}

export interface Txnx002Payload {
  stock_name: string;
  qty: number;
  price: number;
  pnl: number;
  tax_implication?: string;
  order_id?: string;
}

export interface Txnx003Payload {
  stock_name: string;
  reason_code: string;
  alternative_action: string;
  support_link: string;
}

export interface Txnx004Payload {
  company: string;
  amount: number;
  record_date: string;
  bank_account: string;
}

export interface Txnx005Payload {
  amount: number;
  source: string;
  available_balance: number;
}

export interface Risk001Payload {
  shortfall_amount: number;
  current_margin: number;
  required_margin: number;
  deadline: string;
  affected_positions?: Array<{ symbol: string; qty: number; current_value: number }>;
  auto_square_off_time: string;
}

export interface Risk002Payload {
  shortfall_amount: number;
  action_required: string;
  auto_square_off_time: string;
}

export interface Risk003Payload {
  positions_closed: Array<{ symbol: string; qty: number }>;
  pnl_impact: number;
  remaining_positions: number;
}

export interface Risk004Payload {
  risk_metric_breached: string;
  affected_holdings: string[];
  suggestion: string;
}

export interface Risk005Payload {
  over_concentrated_sector: string;
  allocation_pct: number;
}

export interface Sipx001Payload {
  fund_name: string;
  amount: number;
  due_date: string;
  bank_balance_status: string;
}

export interface Sipx002Payload {
  fund_name: string;
  units_allotted: number;
  nav: number;
  total_investment: number;
}

export interface Sipx003Payload {
  fund_name: string;
  reason: string;
  retry_date: string;
  action_required: string;
}

export interface Sipx004Payload {
  current_amount: number;
  suggested_increase: number;
  goal_impact: string;
}

export interface Sipx005Payload {
  goal_name: string;
  percent_complete: number;
  projected_completion: string;
}

export interface Mktx001Payload {
  stock_name: string;
  target_price: number;
  current_price: number;
  direction: 'ABOVE' | 'BELOW';
}

export interface Mktx002Payload {
  stock_name: string;
  circuit_level: string;
  trading_halt_duration: string;
}

export interface Mktx003Payload {
  market_session: 'OPEN' | 'CLOSE';
  index_levels: string;
  overnight_change_pct: number;
}

export interface Mktx004Payload {
  stock_name: string;
  milestone_type: '52W_HIGH' | '52W_LOW';
  milestone_price: number;
  holding_status: string;
}

export interface Mktx005Payload {
  company: string;
  announcement_date: string;
  expected_eps: number;
  historical_eps: number;
}

export interface Regx001Payload {
  expiry_date: string;
  documents_needed: string[];
  submission_link: string;
}

export interface Regx002Payload {
  nominee_status: string;
  deadline: string;
  update_link: string;
}

export interface Regx003Payload {
  trade_date: string;
  pdf_attachment_url: string;
  trade_summary: string;
}

export interface Regx004Payload {
  period: string;
  download_link: string;
  key_figures: string;
}

export interface Regx005Payload {
  change_summary: string;
  user_impact: string;
  effective_date: string;
}

export interface EventPayloadMap {
  'TXNX-001': Txnx001Payload;
  'TXNX-002': Txnx002Payload;
  'TXNX-003': Txnx003Payload;
  'TXNX-004': Txnx004Payload;
  'TXNX-005': Txnx005Payload;
  'RISK-001': Risk001Payload;
  'RISK-002': Risk002Payload;
  'RISK-003': Risk003Payload;
  'RISK-004': Risk004Payload;
  'RISK-005': Risk005Payload;
  'SIPX-001': Sipx001Payload;
  'SIPX-002': Sipx002Payload;
  'SIPX-003': Sipx003Payload;
  'SIPX-004': Sipx004Payload;
  'SIPX-005': Sipx005Payload;
  'MKTX-001': Mktx001Payload;
  'MKTX-002': Mktx002Payload;
  'MKTX-003': Mktx003Payload;
  'MKTX-004': Mktx004Payload;
  'MKTX-005': Mktx005Payload;
  'REGX-001': Regx001Payload;
  'REGX-002': Regx002Payload;
  'REGX-003': Regx003Payload;
  'REGX-004': Regx004Payload;
  'REGX-005': Regx005Payload;
}

export interface IngestEventInput<T extends EventCode = EventCode> {
  event_type: T;
  event_id: string;
  source_system: string;
  timestamp: string;
  priority?: number;
  user_id: string;
  payload: EventPayloadMap[T];
  idempotency_key?: string;
}
