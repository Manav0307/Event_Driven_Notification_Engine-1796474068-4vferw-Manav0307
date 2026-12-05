import { FastifyError, FastifyReply, FastifyRequest } from 'fastify';
import { isPoolExhaustedError } from '../../database/client';
import { AppError } from '../../utils/errors';
import { logger } from '../../utils/logger';

export function globalErrorHandler(
  error: FastifyError | Error,
  request: FastifyRequest,
  reply: FastifyReply,
): void {
  const requestId = request.id || `req_${Date.now()}`;

  if (error instanceof AppError) {
    if (error.statusCode === 503) {
      reply.header('Retry-After', '5');
    }
    reply.status(error.statusCode).send({
      error: error.code,
      message: error.message,
      ...(error.details ? { details: error.details } : {}),
      request_id: requestId,
    });
    return;
  }

  if (isPoolExhaustedError(error)) {
    logger.warn(
      { err: error.message, request_id: requestId },
      'PostgreSQL pool exhausted; shedding load gracefully',
    );
    reply.header('Retry-After', '5').status(503).send({
      error: 'DATABASE_POOL_EXHAUSTED',
      message: 'Service temporarily overloaded; please retry shortly',
      request_id: requestId,
    });
    return;
  }

  logger.error({ err: error, request_id: requestId }, 'Unhandled request error');
  reply.status(500).send({
    error: 'INTERNAL_SERVER_ERROR',
    message: 'An unexpected error occurred',
    request_id: requestId,
  });
}
