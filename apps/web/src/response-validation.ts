import { z } from 'zod';

export class ResponseValidationError extends Error {}

export function checkedResponse<S extends z.ZodTypeAny>(schema: S, value: unknown, message: string): z.output<S> {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new ResponseValidationError(message);
  return parsed.data;
}
