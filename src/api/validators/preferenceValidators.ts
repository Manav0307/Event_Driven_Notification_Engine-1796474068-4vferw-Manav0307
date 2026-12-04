import { z } from 'zod';
import { ValidationError } from '../../utils/errors';

const updatePreferencesSchema = z
  .object({
    category: z.enum(['TXNX', 'RISK', 'SIPX', 'MKTX', 'REGX']),
    channels: z
      .object({
        sms: z.boolean(),
        email: z.boolean(),
        push: z.boolean(),
        whatsapp: z.boolean(),
        in_app: z.boolean(),
      })
      .strict(),
    digest_mode: z.enum(['immediate', 'hourly', 'daily', 'none']),
  })
  .strict();

export type ValidatedPreferenceUpdate = z.infer<typeof updatePreferencesSchema>;

export function validatePreferenceUpdate(input: unknown): ValidatedPreferenceUpdate {
  const result = updatePreferencesSchema.safeParse(input);
  if (!result.success) {
    throw new ValidationError(
      'Preference update validation failed',
      result.error.issues.map((i) => ({
        field: i.path.join('.') || 'body',
        error: i.message,
      })),
    );
  }
  return result.data;
}
