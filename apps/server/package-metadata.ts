import { fileURLToPath } from "node:url";
import { z } from "zod";
import { HarnessError } from "../../packages/contracts/index.ts";
import { readBoundFile } from "../../packages/core/file-access.ts";

const PACKAGE_METADATA_MAX_BYTES = 64 * 1024;
const packageMetadataSchema = z.looseObject({
  version: z.string().regex(/^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9A-Za-z-]*))*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/).max(100),
});

/** Validate the one package-metadata field consumed by host/plugin compatibility paths. */
export function parsePackageVersion(value: unknown): string {
  const parsed = packageMetadataSchema.safeParse(value);
  if (!parsed.success) throw new HarnessError("PACKAGE_METADATA_INVALID", "The packaged package.json metadata is invalid.");
  return parsed.data.version;
}

export async function readPackageVersion(): Promise<string> {
  let value: unknown;
  try {
    value = JSON.parse((await readBoundFile(fileURLToPath(new URL("../../package.json", import.meta.url)), PACKAGE_METADATA_MAX_BYTES)).toString("utf8"));
  } catch { throw new HarnessError("PACKAGE_METADATA_INVALID", "The packaged package.json metadata could not be read."); }
  return parsePackageVersion(value);
}
