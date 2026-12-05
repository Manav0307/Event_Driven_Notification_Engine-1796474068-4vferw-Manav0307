# Groww Personalisation & Feature Store Scoring (Section C5)

## Architecture
- **Redis Feature Store (`UserFeatureStore`, `<2ms` lookup):** Caches per-user behavioral vectors (`activity_7d_sessions_per_day`, `days_since_last_login`, `channel_engagement`, `product_affinity`, `risk_tolerance`, `preferred_digest_mode`).
- **Incremental Feedback Loop:** `recordUserAction()` updates channel engagement scores in real time on `open` (`+0.06`), `click` (`+0.12`), and `dismiss` (`-0.10`).

## Scoring Formula (`ChannelRoutingEngine`)
For each candidate channel $c$:
$$\text{Score}(c) = \text{RegOverride}(c) + \text{UserPref}(c) + \left(60 \cdot \text{DeliveryRate}(c) + 40 \cdot \text{OpenRate}(c)\right) + \text{ArchetypeBoost}(c) - \text{CostPenalty}(c)$$

## Section C5.5 Simulation Results (`MKTX-004` 52-Week High)
1. **Active Trader (`15x/day`, `0` days inactive):** Routes immediately to **`push`** (`+80` active-trader push boost).
2. **Passive SIP Investor (conservative, mutual-fund affinity):** Routes to **`email`** with **`weekly_digest`** recommendation (`+90` passive-investor email boost).
3. **Dormant User (`30+` days since login):** Automatically promotes **`whatsapp`** re-engagement (`+260` dormant re-engagement boost) above push and email.
