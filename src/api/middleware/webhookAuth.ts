import crypto from 'crypto';
import { FastifyReply, FastifyRequest } from 'fastify';
import { getEnv } from '../../config/env';
import { AppError } from '../../utils/errors';

export function computeWebhookHmac(payload: string, secret: string): string {
  return crypto.createHmac('sha256', secret).update(payload).digest('hex');
}

export function verifyWebhookSignature(
  provider: string,
  rawBody: string,
  signatureHeader?: string,
): boolean {
  if (!signatureHeader) return false;
  const env = getEnv();
  const secret =
    provider === 'msg91'
      ? env.MSG91_WEBHOOK_SECRET
      : provider === 'twilio'
        ? env.TWILIO_WEBHOOK_SECRET
        : env.WHATSAPP_WEBHOOK_SECRET;

  const expected = computeWebhookHmac(rawBody, secret);
  const actualBuf = Buffer.from(signatureHeader.replace(/^sha256=/, ''), 'utf8');
  const expectedBuf = Buffer.from(expected, 'utf8');
  if (actualBuf.length !== expectedBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(actualBuf, expectedBuf);
}

export function webhookSignatureHook() {
  return async (
    request: FastifyRequest<{ Params: { provider: string } }>,
    _reply: FastifyReply,
  ): Promise<void> => {
    const provider = request.params.provider;
    const signature = request.headers['x-webhook-signature'] as string | undefined;
    const rawBody = JSON.stringify(request.body ?? {});
    if (!verifyWebhookSignature(provider, rawBody, signature)) {
      throw new AppError('Invalid provider webhook signature', 401, 'INVALID_WEBHOOK_SIGNATURE');
    }
  };
}
