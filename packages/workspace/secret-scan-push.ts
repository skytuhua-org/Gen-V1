// Outgoing-push scan orchestration (issue #1331): collects the exact outgoing
// commit set and scans each introduced patch. Shared by the pre-push
// enforcement in github.ts and the on-demand scan route in workspace-routes.ts
// so the two paths can never drift apart on what "scanned before publication"
// means. Git I/O is injected by the caller; the scan itself stays in
// secret-scan.ts.

import { HarnessError } from '../contracts/index.ts';
import { scanDiff, SECRET_SCAN_FINDING_CAP, SECRET_SCAN_RULES_VERSION, type SecretScanResultV1 } from './secret-scan.ts';

// Scan output ceiling: with -U0 the patch is proportional to added bytes,
// so 20 MiB always covers the scanner's 16 MiB total cap; larger pushes end
// up scan-incomplete (approvable) instead of hitting the git output limit.
export const SECRET_SCAN_OUTPUT_LIMIT = 20 * 1024 * 1024;

/** Scan every outgoing commit reachable from `head` and not on any remote ref,
 * capped at 200 commits. A patch too large to collect or an octopus merge is
 * unchecked, not unscannable: degrade to an incomplete (approvable) scan
 * instead of hard-blocking or silently passing. */
export async function scanOutgoingPushCommits(
  git: (args: string[]) => Promise<string>,
  head: string,
  fingerprintKey: string | Buffer,
): Promise<SecretScanResultV1> {
  const outgoingEntries = (await git(['rev-list', '--parents', '-n', '201', head, '--not', '--remotes'])).trim().split('\n').filter(Boolean).slice(0, 201);
  const commitCap = 200, capped = outgoingEntries.length > commitCap, scanEntries = (capped ? outgoingEntries.slice(0, commitCap) : outgoingEntries).reverse().map(line => line.split(' '));
  // One extra read-only walk maps each outgoing commit to its subject line so
  // findings can name the commit they belong to (#4136 item 5). Subjects are
  // user-controlled content: stripped of NULs, truncated to the contract bound
  // and round-tripped through UTF-8 so lone surrogates cannot fail the
  // contract's unicode refinement client-side.
  const sanitizeSubject = (raw: string) => new TextDecoder('utf-8').decode(new TextEncoder().encode(raw.replace(/\0/g, '').slice(0, 200)));
  const subjects = new Map<string, string>();
  try {
    for (const line of (await git(['log', '--no-decorate', '--format=%H%x00%s', '-n', '201', head, '--not', '--remotes'])).split('\n')) {
      const sep = line.indexOf('\0');
      if (sep > 0) subjects.set(line.slice(0, sep), sanitizeSubject(line.slice(sep + 1)));
    }
  } catch { /* subject enrichment is best-effort; the scan itself must not fail */ }
  const merged = { findings: [] as SecretScanResultV1['findings'], skipped: [] as SecretScanResultV1['skipped'], incompleteReasons: new Set<string>() };
  if (capped) merged.incompleteReasons.add('commit-cap');
  for (const entry of scanEntries) {
    const sha = entry[0]!, isMerge = entry.length > 2, isOctopus = entry.length > 3;
    // Merges are scanned with --remerge-diff: exactly the content the merge
    // itself introduces (conflict resolutions, evil-merge edits) in standard
    // unified format. Inherited lines are already covered by their own
    // outgoing commits or are already published - scanning them per-parent
    // both missed nothing and produced false positives on published content.
    // --remerge-diff silently emits no patch for octopus merges (3+ parents),
    // which would pass as a clean scan: treat them as unchecked instead.
    if (isOctopus) { merged.incompleteReasons.add('unreadable'); continue; }
    let diff;
    try {
      diff = await git(['show', ...(isMerge ? ['--remerge-diff'] : []), '--unified=0', '--full-index', '--no-ext-diff', '--no-textconv', '--format=', '--patch', sha]);
    } catch (error) {
      if (error instanceof HarnessError && error.code === 'RESOURCE_LIMIT') { merged.incompleteReasons.add('unreadable'); continue; }
      throw error;
    }
    const part = scanDiff(diff, { scope: 'push', fingerprintKey, commit: { sha, subject: subjects.get(sha) ?? '' } });
    merged.findings.push(...part.findings);
    merged.skipped.push(...part.skipped);
    if (part.incomplete !== false) for (const reason of part.incomplete.reasons) merged.incompleteReasons.add(reason);
  }
  merged.findings.sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line);
  if (merged.findings.length > SECRET_SCAN_FINDING_CAP) { merged.findings.length = SECRET_SCAN_FINDING_CAP; merged.incompleteReasons.add('finding-cap'); }
  return { version: 1, rulesVersion: SECRET_SCAN_RULES_VERSION, scope: 'push', findings: merged.findings, skipped: merged.skipped, incomplete: merged.incompleteReasons.size === 0 ? false : { reasons: [...merged.incompleteReasons] as never } };
}
