export type CircuitState = 'CLOSED' | 'HALF_OPEN' | 'OPEN';

export interface CircuitBreakerConfig {
  failureThreshold: number;
  windowMs: number;
  openDurationMs: number;
  responseTimeThresholdMs?: number;
}

export interface CircuitStateChangeEvent {
  provider: string;
  from: CircuitState;
  to: CircuitState;
  reason: string;
  timestamp: string;
}

const DEFAULT_CB_CONFIG: CircuitBreakerConfig = {
  failureThreshold: 5,
  windowMs: 60_000,
  openDurationMs: 60_000,
};

export function circuitStateToNumeric(state: CircuitState): number {
  if (state === 'CLOSED') return 0;
  if (state === 'HALF_OPEN') return 1;
  return 2;
}

export class ProviderCircuitBreaker {
  private state: CircuitState = 'CLOSED';
  private failureTimestamps: number[] = [];
  private openedAtMs = 0;
  private halfOpenProbeInFlight = false;
  private readonly config: CircuitBreakerConfig;

  constructor(
    public readonly providerName: string,
    config: Partial<CircuitBreakerConfig> = {},
    private readonly onStateChange?: (event: CircuitStateChangeEvent) => void,
  ) {
    this.config = { ...DEFAULT_CB_CONFIG, ...config };
  }

  public getState(nowMs = Date.now()): CircuitState {
    if (this.state === 'OPEN' && nowMs - this.openedAtMs >= this.config.openDurationMs) {
      this.transitionTo('HALF_OPEN', 'Open cooldown elapsed', nowMs);
    }
    return this.state;
  }

  public canExecute(nowMs = Date.now()): boolean {
    const current = this.getState(nowMs);
    if (current === 'CLOSED') {
      return true;
    }
    if (current === 'HALF_OPEN') {
      if (this.halfOpenProbeInFlight) {
        return false;
      }
      this.halfOpenProbeInFlight = true;
      return true;
    }
    return false;
  }

  public recordSuccess(nowMs = Date.now()): void {
    this.halfOpenProbeInFlight = false;
    this.failureTimestamps = [];
    if (this.state !== 'CLOSED') {
      this.transitionTo('CLOSED', 'Probe succeeded', nowMs);
    }
  }

  public recordFailure(reason: string, nowMs = Date.now()): void {
    this.halfOpenProbeInFlight = false;
    if (this.state === 'HALF_OPEN') {
      this.openedAtMs = nowMs;
      this.transitionTo('OPEN', `HALF_OPEN probe failed: ${reason}`, nowMs);
      return;
    }

    const cutoff = nowMs - this.config.windowMs;
    this.failureTimestamps = this.failureTimestamps.filter((ts) => ts > cutoff);
    this.failureTimestamps.push(nowMs);

    if (this.failureTimestamps.length >= this.config.failureThreshold && this.state === 'CLOSED') {
      this.openedAtMs = nowMs;
      this.transitionTo(
        'OPEN',
        `Failure threshold reached (${this.failureTimestamps.length}/${this.config.failureThreshold}): ${reason}`,
        nowMs,
      );
    }
  }

  private transitionTo(next: CircuitState, reason: string, nowMs: number): void {
    const prev = this.state;
    if (prev === next) return;
    this.state = next;
    this.onStateChange?.({
      provider: this.providerName,
      from: prev,
      to: next,
      reason,
      timestamp: new Date(nowMs).toISOString(),
    });
  }
}

export class CircuitBreakerManager {
  private readonly breakers = new Map<string, ProviderCircuitBreaker>();

  constructor(
    private readonly defaultConfig: Partial<CircuitBreakerConfig> = {},
    private readonly onStateChange?: (event: CircuitStateChangeEvent) => void,
  ) {}

  public getBreaker(providerName: string): ProviderCircuitBreaker {
    let breaker = this.breakers.get(providerName);
    if (!breaker) {
      breaker = new ProviderCircuitBreaker(providerName, this.defaultConfig, this.onStateChange);
      this.breakers.set(providerName, breaker);
    }
    return breaker;
  }

  public getAllStates(): Record<string, CircuitState> {
    const out: Record<string, CircuitState> = {};
    for (const [name, b] of this.breakers.entries()) {
      out[name] = b.getState();
    }
    return out;
  }
}
