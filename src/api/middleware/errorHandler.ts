import { FastifyError, FastifyReply, FastifyRequest } from 'fastify';
import { AppError } from '../../utils/errors';
import { logger } from '../../utils/logger';

export function globalErrorHandler(
  error: FastifyError | Error,
  request: FastifyRequest,
  reply: FastifyReply,
): void {
  const requestId = request.id || `req_${Date.now()}`;

  if (error instanceof AppError) {
    reply.status(error.statusCode).send({
      error: error.code,
      message: error.message,
      ...(error.details ? { details: error.details } : {}),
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
