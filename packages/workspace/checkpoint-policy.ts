import { CHECKPOINT_V1_LIMITS, checkpointPathSchema } from "../contracts/workspace-checkpoints.ts";

const SECRET_NAME = /(^|\.)(env|secrets?|credentials?|tokens?|keys?|id_rsa|id_dsa|id_ecdsa|id_ed25519|known_hosts|authorized_keys|htpasswd|netrc|npmrc|pypirc|aws_|kube|dockerconfig|session|cookie|accounts?)($|[._-])/i;
const SECRET_EXT = /\.(env|pem|key|p12|pfx|jks|keystore|ppk|der|crt|kdbx|asc|gpg)$/i;

/** Shared secret-name predicate: also used by the manual editor's protected-path check (issue #1344). */
export const secretPathName = (path: string): boolean => {
  const name = path.split("/").at(-1) ?? path;
  return SECRET_NAME.test(name) || SECRET_EXT.test(name);
};

const isBinary = (data: Buffer) => data.includes(0);

/** Checkpoint admission/exclusion policy shared by capture, restore overwrite
 * safety, and the public coordinator surface. */
export const exclusionReason = (path: string, data: Buffer | null, statBytes?: number): "secret" | "binary" | "too_large" | "unsupported" | null => {
  if (secretPathName(path)) return "secret";
  if (!checkpointPathSchema.safeParse(path).success) return "unsupported";
  const size = statBytes ?? data?.length ?? 0;
  if (size > CHECKPOINT_V1_LIMITS.fileBytes) return "too_large";
  if (data && isBinary(data)) return "binary";
  return null;
};
