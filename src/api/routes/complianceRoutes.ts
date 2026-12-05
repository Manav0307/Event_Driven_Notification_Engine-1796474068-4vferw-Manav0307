import { FastifyInstance } from 'fastify';
import type { ComplianceAuditService } from '../../compliance/auditService';
import { AuthService, requireAuth } from '../middleware/authMiddleware';
import { RATE_LIMITS, rateLimitHook, SlidingWindowRateLimiter } from '../middleware/rateLimiter';

export function registerComplianceRoutes(
  app: FastifyInstance,
  auditService: ComplianceAuditService,
  authService?: AuthService,
  rateLimiter?: SlidingWindowRateLimiter,
): void {
  const preHandler = [
    ...(authService ? [requireAuth(authService, ['ADMIN', 'OPERATOR'])] : []),
    ...(rateLimiter ? [rateLimitHook(rateLimiter, RATE_LIMITS.STANDARD_API)] : []),
  ];

  app.get<{ Querystring: { days?: string; format?: string } }>(
    '/api/v1/compliance/audit-report',
    { preHandler },
    async (request, reply) => {
      const days = request.query.days ? Math.max(1, Number(request.query.days)) : 90;
      const report = await auditService.generateAuditReport(days);
      if (request.query.format === 'csv') {
        const csv = auditService.formatAuditCsv(report);
        return reply
          .header('Content-Type', 'text/csv; charset=utf-8')
          .header('Content-Disposition', 'attachment; filename="trai-compliance-audit.csv"')
          .status(200)
          .send(csv);
      }
      return reply.status(200).send(report);
    },
  );
}
