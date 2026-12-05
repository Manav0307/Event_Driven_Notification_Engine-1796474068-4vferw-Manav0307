# Challenge 3: The TRAI Compliance Audit (Section B2.3)

## Deliverable
`ComplianceAuditService` ([auditService.ts](../../src/compliance/auditService.ts)) and RBAC-protected endpoint `GET /api/v1/compliance/audit-report?days=90&format=json|csv` produce:
1. Every SMS dispatched over the last 90 days with `dnd_checked`, `dnd_check_timestamp`, and `dnd_result`.
2. Promotional consent verification joined against immutable `consent_records`.
3. SEBI margin-call delivery timestamps (`created_at`, `delivered_at`, `latency_ms`, `within_sebi_10s_sla`).
4. Complete state transition history for any notification via `GET /api/v1/notifications/:notificationId`.
