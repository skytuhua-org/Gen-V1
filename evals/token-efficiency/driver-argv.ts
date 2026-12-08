import { createHash } from 'node:crypto';

const nonsemanticLocationArgs = new Set(['--manifest', '--out', '--auth-file', '--gen-v1-rows']);

/** Canonicalize the invocation identity that belongs in a frozen driver digest.
 * Local file locations do not change model behavior. Manifest/row contents are
 * bound by their own digests and OAuth credentials by account-scope validation,
 * so including host-specific paths would make otherwise identical retry or
 * replication invocations impossible without weakening provenance. */
export function semanticDriverArgv(argv: readonly string[]): string[] {
  const semantic: [string, string][] = [];
  const seen = new Set<string>();
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]!;
    if (seen.has(arg)) throw new Error(`Frozen driver argv repeats option: ${arg}`);
    seen.add(arg);
    if (nonsemanticLocationArgs.has(arg)) {
      semantic.push([arg, '<redacted-location>']);
      index++;
      continue;
    }
    semantic.push([arg, argv[index + 1] ?? '']);
    index++;
  }
  return semantic.sort(([left], [right]) => left === right ? 0 : left < right ? -1 : 1).flat();
}

export function driverArgvDigest(argv: readonly string[]): string {
  return createHash('sha256').update(JSON.stringify(semanticDriverArgv(argv))).digest('hex');
}
