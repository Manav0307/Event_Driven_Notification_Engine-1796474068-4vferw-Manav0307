import type { Knex } from 'knex';
import type { NotificationRecord } from '../database/models/types';

export interface VariantStats {
  template_id: string;
  template_version: number;
  delivered: number;
  opened_or_read: number;
  open_rate: number;
}

export interface AbTestEvaluation {
  event_type: string;
  variants: VariantStats[];
  z_score: number;
  p_value: number;
  statistically_significant: boolean;
  confidence_level: number;
  winner_template_id: string | null;
}

/**
 * Standard normal cumulative distribution function (Abramowitz & Stegun approximation).
 */
function normalCdf(x: number): number {
  const t = 1 / (1 + 0.2316419 * Math.abs(x));
  const d = 0.3989423 * Math.exp((-x * x) / 2);
  const prob =
    d *
    t *
    (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
  return x > 0 ? 1 - prob : prob;
}

export function evaluateTwoProportionSignificance(
  v1: { delivered: number; conversions: number },
  v2: { delivered: number; conversions: number },
): { zScore: number; pValue: number; significant: boolean } {
  if (v1.delivered < 10 || v2.delivered < 10) {
    return { zScore: 0, pValue: 1, significant: false };
  }
  const p1 = v1.conversions / v1.delivered;
  const p2 = v2.conversions / v2.delivered;
  const pooled = (v1.conversions + v2.conversions) / (v1.delivered + v2.delivered);
  const se = Math.sqrt(pooled * (1 - pooled) * (1 / v1.delivered + 1 / v2.delivered));
  if (se === 0) {
    return { zScore: 0, pValue: 1, significant: false };
  }
  const zScore = Number(((p2 - p1) / se).toFixed(4));
  const pValue = Number((2 * (1 - normalCdf(Math.abs(zScore)))).toFixed(6));
  return {
    zScore,
    pValue,
    significant: pValue < 0.05,
  };
}

export class AbTestingService {
  constructor(private readonly db: Knex) {}

  public async getAbTestReport(eventType: string): Promise<AbTestEvaluation> {
    const rows = await this.db<NotificationRecord>('notifications').where({
      event_type: eventType,
    });

    const map = new Map<
      string,
      { template_id: string; template_version: number; delivered: number; opened: number }
    >();

    for (const r of rows) {
      if (r.status !== 'DELIVERED' && r.status !== 'READ') continue;
      const key = `${r.template_id}:${r.template_version}`;
      const entry = map.get(key) ?? {
        template_id: r.template_id,
        template_version: r.template_version,
        delivered: 0,
        opened: 0,
      };
      entry.delivered++;
      if (r.status === 'READ' || r.read_at) {
        entry.opened++;
      }
      map.set(key, entry);
    }

    const variants: VariantStats[] = Array.from(map.values())
      .sort((a, b) => a.template_version - b.template_version)
      .map((v) => ({
        template_id: v.template_id,
        template_version: v.template_version,
        delivered: v.delivered,
        opened_or_read: v.opened,
        open_rate: v.delivered > 0 ? Number((v.opened / v.delivered).toFixed(4)) : 0,
      }));

    if (variants.length < 2) {
      return {
        event_type: eventType,
        variants,
        z_score: 0,
        p_value: 1,
        statistically_significant: false,
        confidence_level: 0,
        winner_template_id: null,
      };
    }

    const a = variants[0]!;
    const b = variants[1]!;
    const sig = evaluateTwoProportionSignificance(
      { delivered: a.delivered, conversions: a.opened_or_read },
      { delivered: b.delivered, conversions: b.opened_or_read },
    );

    const winner = sig.significant
      ? b.open_rate >= a.open_rate
        ? b.template_id
        : a.template_id
      : null;

    return {
      event_type: eventType,
      variants,
      z_score: sig.zScore,
      p_value: sig.pValue,
      statistically_significant: sig.significant,
      confidence_level: Number(((1 - sig.pValue) * 100).toFixed(2)),
      winner_template_id: winner,
    };
  }
}
