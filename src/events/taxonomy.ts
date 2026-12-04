import fs from 'fs';
import path from 'path';
import yaml from 'js-yaml';
import type { DndClassification, NotificationChannel } from '../database/models/types';

export type EventCategory = 'TXNX' | 'RISK' | 'SIPX' | 'MKTX' | 'REGX';
export type EventUrgency = 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW';

export type EventCode =
  | 'TXNX-001'
  | 'TXNX-002'
  | 'TXNX-003'
  | 'TXNX-004'
  | 'TXNX-005'
  | 'RISK-001'
  | 'RISK-002'
  | 'RISK-003'
  | 'RISK-004'
  | 'RISK-005'
  | 'SIPX-001'
  | 'SIPX-002'
  | 'SIPX-003'
  | 'SIPX-004'
  | 'SIPX-005'
  | 'MKTX-001'
  | 'MKTX-002'
  | 'MKTX-003'
  | 'MKTX-004'
  | 'MKTX-005'
  | 'REGX-001'
  | 'REGX-002'
  | 'REGX-003'
  | 'REGX-004'
  | 'REGX-005';

export interface EventTaxonomyEntry {
  code: EventCode;
  name: string;
  category: EventCategory;
  urgency: EventUrgency;
  priority: number;
  regulatory: string;
  is_regulatory_mandate: boolean;
  dnd_classification: DndClassification;
  channels: NotificationChannel[];
  mandatory_channels: NotificationChannel[];
  max_latency_ms: number;
  personalisation_fields: string[];
}

interface RawTaxonomyYaml {
  events: EventTaxonomyEntry[];
}

let taxonomyMapCache: Map<EventCode, EventTaxonomyEntry> | null = null;

export function loadEventTaxonomy(): Map<EventCode, EventTaxonomyEntry> {
  if (taxonomyMapCache) {
    return taxonomyMapCache;
  }
  const yamlPath = path.resolve(__dirname, 'taxonomy.yaml');
  const raw = yaml.load(fs.readFileSync(yamlPath, 'utf8')) as RawTaxonomyYaml;
  const map = new Map<EventCode, EventTaxonomyEntry>();
  for (const entry of raw.events) {
    map.set(entry.code, entry);
  }
  taxonomyMapCache = map;
  return map;
}

export function getEventDefinition(code: EventCode): EventTaxonomyEntry {
  const def = loadEventTaxonomy().get(code);
  if (!def) {
    throw new Error(`Unknown event code in taxonomy: ${code}`);
  }
  return def;
}

export function getAllEventDefinitions(): EventTaxonomyEntry[] {
  return Array.from(loadEventTaxonomy().values());
}

export function getRegulatoryOverridesByCategory(): Array<{
  event_type: EventCode;
  category: EventCategory;
  channels: NotificationChannel[];
  cannot_disable: boolean;
}> {
  return getAllEventDefinitions()
    .filter((e) => e.is_regulatory_mandate && e.mandatory_channels.length > 0)
    .map((e) => ({
      event_type: e.code,
      category: e.category,
      channels: e.mandatory_channels,
      cannot_disable: true,
    }));
}
