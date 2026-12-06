import { z } from "zod";

/** Fail closed before malformed durable/read-model evidence leaves the authenticated host boundary. */
export function validatedResponse<Schema extends z.ZodTypeAny>(schema: Schema, value: unknown): z.infer<Schema> {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new Error("The host read model response is invalid.");
  return parsed.data;
}
