# Challenge 5: The Multi-Language RBI Emergency Notice (Section B2.5)

## Throughput Calculation
- **Total Target:** 4,200,000 users within 4 hours (`14,400` seconds).
- **Sustained Rate:** `4,200,000 / 14,400 = 291.67` -> **292 notifications/second** (`1,050,000/hr`, `17,500/min`).
- **Scaling Strategy:**
  1. **Kafka Partitioning:** 12+ partitions on `notification-events` with stateless horizontal worker replicas (`~25–30 msg/s` per worker).
  2. **Priority Cohort Ordering:** `EmergencyBroadcastDispatcher` ([emergencyDispatcher.ts](../../src/notifications/engine/emergencyDispatcher.ts)) dispatches active margin-position users first (`priority=2`) ahead of general users (`priority=5`).
  3. **5-Language Native Rendering:** Native `REGX-005` templates across `en (20%)`, `hi (42%)`, `mr (18%)`, `ta (12%)`, and `te (8%)` with pre-compiled Handlebars caching.
  4. **Cohort Monitoring:** `GET /api/v1/analytics/languages?event_type=REGX-005` tracks per-language delivery & cap/quiet holds so no language cohort is systematically delayed.
