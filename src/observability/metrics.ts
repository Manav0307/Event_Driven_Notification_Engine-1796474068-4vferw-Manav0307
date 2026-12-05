import { Counter, Gauge, Histogram, Registry } from 'prom-client';

export class MetricsService {
  public readonly registry: Registry;

  public readonly eventsReceivedTotal: Counter<'event_type' | 'priority'>;
  public readonly eventsDeduplicatedTotal: Counter<'event_type'>;
  public readonly deliveryTotal: Counter<'channel' | 'provider' | 'status'>;
  public readonly deliveryLatencySeconds: Histogram<'channel' | 'priority'>;
  public readonly frequencyCapHitsTotal: Counter<'cap_type' | 'event_type'>;
  public readonly dndBlocksTotal: Counter<'classification'>;
  public readonly dlqDepth: Gauge;
  public readonly retryTotal: Counter<'attempt' | 'provider'>;
  public readonly kafkaConsumerLag: Gauge<'topic' | 'partition' | 'consumer_group'>;
  public readonly providerCircuitState: Gauge<'provider'>;

  constructor() {
    this.registry = new Registry();

    this.eventsReceivedTotal = new Counter({
      name: 'notification_events_received_total',
      help: 'Total notification events received',
      labelNames: ['event_type', 'priority'],
      registers: [this.registry],
    });

    this.eventsDeduplicatedTotal = new Counter({
      name: 'notification_events_deduplicated_total',
      help: 'Total duplicate notification events blocked at ingestion',
      labelNames: ['event_type'],
      registers: [this.registry],
    });

    this.deliveryTotal = new Counter({
      name: 'notification_delivery_total',
      help: 'Total notification deliveries by channel, provider, and status',
      labelNames: ['channel', 'provider', 'status'],
      registers: [this.registry],
    });

    this.deliveryLatencySeconds = new Histogram({
      name: 'notification_delivery_latency_seconds',
      help: 'End-to-end notification delivery latency in seconds',
      labelNames: ['channel', 'priority'],
      buckets: [0.1, 0.5, 1, 2, 5, 10, 30, 60, 120],
      registers: [this.registry],
    });

    this.frequencyCapHitsTotal = new Counter({
      name: 'notification_frequency_cap_hits_total',
      help: 'Total notifications blocked by frequency capping',
      labelNames: ['cap_type', 'event_type'],
      registers: [this.registry],
    });

    this.dndBlocksTotal = new Counter({
      name: 'notification_dnd_blocks_total',
      help: 'Total notifications blocked by TRAI DND rules',
      labelNames: ['classification'],
      registers: [this.registry],
    });

    this.dlqDepth = new Gauge({
      name: 'notification_dlq_depth',
      help: 'Current unresolved Dead Letter Queue depth',
      registers: [this.registry],
    });

    this.retryTotal = new Counter({
      name: 'notification_retry_total',
      help: 'Total delivery retry attempts',
      labelNames: ['attempt', 'provider'],
      registers: [this.registry],
    });

    this.kafkaConsumerLag = new Gauge({
      name: 'kafka_consumer_lag',
      help: 'Current Kafka consumer lag per topic partition and group',
      labelNames: ['topic', 'partition', 'consumer_group'],
      registers: [this.registry],
    });

    this.providerCircuitState = new Gauge({
      name: 'delivery_provider_circuit_state',
      help: 'Circuit breaker state per provider (0=CLOSED, 1=HALF_OPEN, 2=OPEN)',
      labelNames: ['provider'],
      registers: [this.registry],
    });
  }

  public async getMetricsText(): Promise<string> {
    return this.registry.metrics();
  }
}

export const metricsService = new MetricsService();
