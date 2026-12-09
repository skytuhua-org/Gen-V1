// Deterministic runner for the Python unittest manifest (issue #3783 T02).
// Reads scripts/python-test-manifest.json, executes every entry capable on the
// current platform in sorted order, and exits non-zero on any validation or
// child failure rather than silently skipping coverage.
import { readFileSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const PLATFORMS = new Set(['win32', 'linux', 'darwin']);

export function loadManifest(path) {
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    return { error: 'manifest unreadable: ' + error.message };
  }
  if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.entries)) return { error: 'manifest must be version 1 with an entries array' };
  const seen = new Set();
  const root = fileURLToPath(new URL('..', import.meta.url));
  for (const entry of parsed.entries) {
    if (!entry || typeof entry.file !== 'string' || !/^tests\/[^/\\]+\.py$/.test(entry.file)) return { error: 'manifest entry has an invalid file: ' + JSON.stringify(entry) };
    if (seen.has(entry.file)) return { error: 'duplicate manifest entry: ' + entry.file };
    seen.add(entry.file);
    if (!Array.isArray(entry.platforms) || entry.platforms.length === 0 || entry.platforms.some(p => !PLATFORMS.has(p))) return { error: 'invalid platforms for ' + entry.file };
    if (!Number.isInteger(entry.timeoutSeconds) || entry.timeoutSeconds < 1 || entry.timeoutSeconds > 1800) return { error: 'invalid timeoutSeconds for ' + entry.file };
    if (!existsSync(root + '/' + entry.file)) return { error: 'manifest entry does not exist on disk: ' + entry.file };
  }
  return { entries: parsed.entries };
}

export function selectEntries(entries, platform = process.platform) {
  return entries.filter(entry => entry.platforms.includes(platform)).map(entry => entry.file).sort();
}

export function runEntries(entries, platform = process.platform, spawn = spawnSync) {
  const files = selectEntries(entries, platform);
  const results = [];
  for (const file of files) {
    const entry = entries.find(e => e.file === file);
    const child = spawn(platform === 'win32' ? 'python' : 'python3', ['-I', '-S', '-B', file], {
      encoding: 'utf8',
      timeout: entry.timeoutSeconds * 1000,
    });
    const status = child.error ? 'error' : child.status === 0 ? 'ok' : 'failed';
    results.push({ file, status, code: child.status, signal: child.signal, error: child.error?.message });
    console.log('[python-tests] ' + status + ' ' + file + (child.error ? ' (' + child.error.message + ')' : ' exit=' + child.status));
  }
  return results;
}

export function runPythonTests(manifestPath, platform = process.platform, spawn = spawnSync) {
  const loaded = loadManifest(manifestPath);
  if (loaded.error) {
    console.error('[python-tests] invalid manifest: ' + loaded.error);
    return 1;
  }
  const results = runEntries(loaded.entries, platform, spawn);
  const failed = results.filter(r => r.status !== 'ok');
  console.log('[python-tests] ran=' + results.length + ' failed=' + failed.length + ' platform=' + platform);
  return failed.length === 0 ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const manifestPath = process.argv[2] || fileURLToPath(new URL('./python-test-manifest.json', import.meta.url));
  process.exit(runPythonTests(manifestPath));
}
