import { sha256Json } from "../core/hash.ts";
import { z } from "zod";
import type { ComparisonCheck } from "../contracts/code-review.ts";

export const reviewHash = (value: unknown) => sha256Json(value);
export const localPath = (value: string) =>
  value.length <= 1024 &&
  !/[\\:\0]/.test(value) &&
  !value.startsWith("/") &&
  !value.split("/").some((part) => !part || part === "." || part === ".." || part.toLowerCase() === ".git");
export function normalizeChecks(rows: unknown[] | null): ComparisonCheck[] {
  return (rows ?? []).map((row) => {
    const data = z
      .object({
        name: z.string().max(1024).optional(),
        context: z.string().max(1024).optional(),
        status: z.string().optional(),
        conclusion: z.string().nullable().optional(),
        state: z.string().optional(),
      })
      .safeParse(row);
    if (!data.success) return { name: "Unknown check", status: "unknown" };
    const value = data.data,
      state = value.conclusion || value.state || value.status || "";
    return {
      name: value.name ?? value.context ?? "Unknown check",
      status: ["SUCCESS", "EXPECTED"].includes(state)
        ? state === "SUCCESS"
          ? "passed"
          : "pending"
        : ["FAILURE", "ERROR", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED", "STARTUP_FAILURE", "STALE"].includes(state)
          ? "failed"
          : ["PENDING", "QUEUED", "IN_PROGRESS", "WAITING", "REQUESTED", "PENDING_DEPLOYMENT"].includes(state)
            ? "pending"
            : ["NEUTRAL", "SKIPPED"].includes(state)
              ? "neutral"
              : "unknown",
    };
  });
}
