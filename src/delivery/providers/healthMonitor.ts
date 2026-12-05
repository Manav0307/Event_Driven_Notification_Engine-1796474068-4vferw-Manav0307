import { CircuitBreakerManager, circuitStateToNumeric } from '../circuit-breaker/circuitBreaker';
import { metricsService } from '../../observability/metrics';
import { ProviderRegistry } from './providerRegistry';

export interface ProviderHealthStatus {
  provider: string;
  channel: string;
  mode: string;
  circuitState: string;
  healthy: boolean;
  checkedAt: string;
}

export class ProviderHealthMonitor {
  constructor(
    private readonly registry: ProviderRegistry,
    private readonly circuitBreakers: CircuitBreakerManager,
  ) {}

  public async checkAll(): Promise<ProviderHealthStatus[]> {
    const results: ProviderHealthStatus[] = [];
    for (const provider of this.registry.getAllProviders()) {
      const mode = provider.getEffectiveMode();
      const breaker = this.circuitBreakers.getBreaker(provider.name);
      let healthy = mode !== 'disabled';

      if (healthy) {
        try {
          const quota = await provider.getQuota();
          healthy = quota.remaining > 0;
        } catch {
          healthy = false;
          breaker.recordFailure('Active health check failed');
        }
      }

      const state = breaker.getState();
      metricsService.providerCircuitState.set(
        { provider: provider.name },
        circuitStateToNumeric(state),
      );

      results.push({
        provider: provider.name,
        channel: provider.channel,
        mode,
        circuitState: state,
        healthy: healthy && state !== 'OPEN',
        checkedAt: new Date().toISOString(),
      });
    }
    return results;
  }
}
