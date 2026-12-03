import {chromium, expect, type Browser, type Page} from '@playwright/test';
import {spawn, type ChildProcess} from 'node:child_process';
import {createHash, randomUUID} from 'node:crypto';
import {copyFile, lstat, mkdir, readFile, rm, writeFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {isAbsolute, join, resolve, win32} from 'node:path';
import {Store} from '../packages/storage/store.ts';
import type {Message} from '../packages/contracts/index.ts';
import {terminateProcessTree} from '../packages/runtime-pi/process-tree.ts';
import {assertWrapperArguments, verificationPorts} from './portable-verification.ts';
import {
  assertInstalledCleanExit,
  closeInstalledApplication,
  installedCommandArguments,
  installedVerificationEnvironment,
  runOwned,
  waitForInstalledMainPage,
} from './verify-installed-desktop.ts';

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const FORGET_TEXT = 'Private disposable retention note: keep the amber launch schedule local.';

interface ElapsedStart {
  eligibleAfter: string;
  itemId: string;
  deletionRevision: number;
  sourceExclusion: {sourceId: string; digest: string};
  affectedDerivedArtifacts: string[];
  preservedFixture: string;
  originalEvidence: string;
  installer: {path: string; sha256: string; bytes: number};
  seed: {
    evidenceRoot: {path: string; dev: string; ino: string};
    profile: {path: string; dev: string; ino: string};
    projectId: string;
    threadId: string;
    items: {forget: {id: string}};
  };
}
interface BackupCustody {file: string; sha256: string; bytes: number; containsForgetItemText: boolean}
interface StaticInspection {
  tombstonePresent: boolean;
  purgeStatus: string | null;
  itemRows: number;
  revisionRows: number;
  sourceRows: number;
  derivedRows: number;
  sourceMessagePreserved: boolean;
  rawTextOccurrences: number;
  sqliteSha256: string;
}

function baseEnvironment(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of ['PATH','Path','SystemRoot','SYSTEMROOT','WINDIR','COMSPEC','PATHEXT','LANG','LC_ALL','TERM','TEMP','TMP','USERPROFILE','HOME','LOCALAPPDATA','APPDATA']) if (process.env[key] !== undefined) env[key] = process.env[key];
  return env;
}
async function readJson<T>(path: string): Promise<T> { return JSON.parse(await readFile(path, 'utf8')) as T; }
async function fileBytes(path: string) { return readFile(path); }
async function verifyFile(path: string, expected: {sha256: string; bytes: number}, label: string) {
  const bytes = await fileBytes(path);
  if (bytes.length !== expected.bytes || sha256(bytes) !== expected.sha256) throw Error(label + ' identity changed.');
  return bytes;
}
export function assertElapsedRetentionEligible(start: ElapsedStart, now = Date.now()): true {
  const eligible = Date.parse(start.eligibleAfter);
  if (!Number.isFinite(eligible)) throw Error('Invalid elapsed-retention eligibility timestamp.');
  if (now < eligible) throw Error('HOLD_ELAPSED_INSTALLED_RETENTION: the real seven-day retention interval has not elapsed.');
  return true;
}
async function inspectStatic(hostDir: string, start: ElapsedStart): Promise<StaticInspection> {
  const sqlite = join(hostDir, 'harness.sqlite'), bytes = await readFile(sqlite);
  const store = new Store(hostDir);
  try {
    const tombstones = store.all<{tombstone: {itemId: string; purgeStatus: string}}>('projectMemoryTombstone');
    const tombstone = tombstones.find(entry => entry.tombstone.itemId === start.itemId)?.tombstone;
    const revisions = store.all<{item: {id: string}}>('projectMemoryRevision').filter(row => row.item.id === start.itemId);
    const items = store.all<{item: {id: string}}>('projectMemoryItem').filter(row => row.item.id === start.itemId);
    const sources = store.all<{ref: {digest: string}}>('projectMemorySource').filter(row => row.ref.digest === start.sourceExclusion.digest);
    const derived = store.all<{id: string}>('projectMemoryDerived').filter(row => start.affectedDerivedArtifacts.includes(row.id));
    const message = store.get<Message>('message', start.sourceExclusion.sourceId);
    return {
      tombstonePresent: Boolean(tombstone), purgeStatus: tombstone?.purgeStatus ?? null,
      itemRows: items.length, revisionRows: revisions.length, sourceRows: sources.length, derivedRows: derived.length,
      sourceMessagePreserved: message?.content === FORGET_TEXT,
      rawTextOccurrences: bytes.length ? bytes.toString('utf8').split(FORGET_TEXT).length - 1 : 0,
      sqliteSha256: sha256(bytes),
    };
  } finally { store.close(); }
}
async function checkpointHost(hostDir: string) {
  const store = new Store(hostDir);
  try { store.db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); }
  finally { store.close(); }
}
function assertPurgedInspection(inspection: StaticInspection, label: string) {
  const failures: string[] = [];
  if (!inspection.tombstonePresent) failures.push('tombstone missing');
  if (inspection.purgeStatus !== 'COMPLETE') failures.push('purgeStatus=' + inspection.purgeStatus);
  if (inspection.itemRows) failures.push('item rows remain');
  if (inspection.revisionRows) failures.push('revision rows remain');
  if (inspection.sourceRows) failures.push('excluded source snapshot rows remain');
  if (inspection.derivedRows) failures.push('affected derived rows remain');
  if (!inspection.sourceMessagePreserved) failures.push('native source message missing');
  if (inspection.rawTextOccurrences !== 1) failures.push('raw text occurrences=' + inspection.rawTextOccurrences + ' rather than exactly the preserved native message');
  if (failures.length) throw Error(label + ': ' + failures.join('; '));
}
async function installElapsedBuild(proofDir: string, installer: string) {
  const installDirectory = join(proofDir, 'installed');
  if (existsSync(installDirectory)) throw Error('Elapsed-retention install destination already exists.');
  await runOwned(installer, installedCommandArguments('install', installDirectory), {cwd: proofDir, env: baseEnvironment(), timeoutMs: 1200000, rawTail: true, phase: 'installer'});
  const executable = join(installDirectory, 'Gen V1.exe');
  if (!existsSync(executable)) throw Error('Elapsed-retention installed executable is missing.');
  return {executable, installDirectory};
}
async function uninstallElapsedBuild(installDirectory: string, proofDir: string) {
  const uninstaller = join(installDirectory, 'Uninstall Gen V1.exe');
  if (!existsSync(uninstaller)) throw Error('Elapsed-retention owned uninstaller is missing.');
  await runOwned(uninstaller, installedCommandArguments('uninstall', installDirectory), {cwd: proofDir, env: baseEnvironment(), timeoutMs: 180000, rawTail: true, phase: 'uninstaller'});
  await expect.poll(() => existsSync(installDirectory), {timeout: 120000, intervals: [250, 500, 1000]}).toBe(false);
  return {status: 'uninstalled-owned-installation'};
}
async function launchElapsedInstalled(executable: string, profileRoot: string, label: string) {
  const ports = await verificationPorts(), [hostPort, , debugPort] = ports, nonce = randomUUID();
  const origin = 'http://127.0.0.1:' + hostPort, debugOrigin = 'http://127.0.0.1:' + debugPort;
  const child = spawn(executable, ['--remote-debugging-port=' + debugPort, '--remote-debugging-address=127.0.0.1', '--enable-automation', '--harness-verification=' + nonce], {cwd: win32.dirname(executable), env: installedVerificationEnvironment(profileRoot, ports, 'enabled'), windowsHide: false, stdio: 'ignore'});
  let browser: Browser | undefined, launchError: Error | undefined;
  child.once('error', error => { launchError = error; });
  try {
    await expect.poll(async () => {
      if (launchError) throw launchError;
      if (child.exitCode !== null || child.signalCode !== null) throw Error('Elapsed-retention installed application exited before readiness.');
      try { return (await fetch(debugOrigin + '/json/version', {signal: AbortSignal.timeout(1000)})).ok; } catch { return false; }
    }, {timeout: 30000, intervals: [100, 250, 500]}).toBe(true);
    browser = await chromium.connectOverCDP(debugOrigin);
    const verifyOwner = async () => {
      const session = await browser!.newBrowserCDPSession();
      try {
        const {arguments: args} = await session.send('Browser.getBrowserCommandLine');
        assertWrapperArguments(args, nonce);
        if (resolve(args[0] ?? '').toLowerCase() !== resolve(executable).toLowerCase()) throw Error('Debug browser is not the exact elapsed-retention executable.');
      } finally { await session.detach(); }
    };
    await verifyOwner();
    const page: Page = await waitForInstalledMainPage({child, origin, pages: () => browser!.contexts().flatMap(context => context.pages()), verifyOwner, launchError: () => launchError, observe: () => {}});
    page.setDefaultTimeout(30000);
    await expect(page.getByRole('textbox', {name: 'Message', exact: true})).toBeEnabled({timeout: 30000});
    return {child, browser, page, label};
  } catch (error) {
    if (browser) await browser.close().catch(() => {});
    if (child.exitCode === null && child.signalCode === null) await terminateProcessTree(child);
    throw error;
  }
}
async function closeElapsedInstalled(running: {child: ChildProcess; browser: Browser; page: Page}) {
  await closeInstalledApplication(running.page, running.child);
  assertInstalledCleanExit(running.child);
  await running.browser.close().catch(() => {});
}
async function runInstalledPurgePass(executable: string, profileRoot: string, start: ElapsedStart, label: string) {
  const running = await launchElapsedInstalled(executable, profileRoot, label);
  try {
    const view = await running.page.evaluate(async ({projectId, threadId}) => {
      const response = await fetch('/api/projects/' + encodeURIComponent(projectId) + '/memory?' + new URLSearchParams({threadId}), {credentials: 'same-origin', cache: 'no-store'});
      if (!response.ok) throw new Error('memory read failed: ' + response.status);
      return response.json() as Promise<{items: {item: {id: string}}[]; tombstones: {itemId: string; purgeStatus: string}[]}>;
    }, {projectId: start.seed.projectId, threadId: start.seed.threadId});
    if (view.items.some(row => row.item.id === start.itemId)) throw Error(label + ': forgotten item is visible in installed memory review.');
    await running.page.waitForTimeout(75_000);
  } finally {
    await closeElapsedInstalled(running);
  }
}
async function runPinnedReaderPurgePass(executable: string, profileRoot: string, hostDir: string, start: ElapsedStart) {
  const reader = new DatabaseSync(join(hostDir, 'harness.sqlite'), {readOnly: true});
  reader.exec('BEGIN');
  reader.prepare('SELECT COUNT(*) FROM entities').get();
  try {
    await runInstalledPurgePass(executable, profileRoot, start, 'pinned-reader elapsed restart');
    const held = await inspectStatic(hostDir, start);
    if (!held.tombstonePresent || held.purgeStatus !== 'PENDING') throw Error('pinned-reader elapsed restart: purge did not remain pending while the old reader held pages.');
    return {...held, readerHeld: true, installedRestart: true, noRecallInReview: true, productionSchedulerWaitMs: 75000};
  } finally {
    try { reader.exec('ROLLBACK'); } catch { /* The transaction may already be closed after a failure. */ }
    reader.close();
  }
}
export async function verifyM05ElapsedRetention(startPath = 'C:/m05-elapsed-retention-start.json', custodyPath = 'C:/m05-elapsed-retention-fixture/pre-purge-backup-custody.json', outputRoot = 'C:/m05-elapsed-retention-final-proof') {
  const startedAt = new Date().toISOString();
  const start = await readJson<ElapsedStart>(startPath), custody = await readJson<BackupCustody>(custodyPath);
  assertElapsedRetentionEligible(start);
  if (!isAbsolute(outputRoot)) throw Error('Elapsed-retention proof output must be absolute.');
  if (existsSync(outputRoot)) throw Error('Elapsed-retention proof output already exists: ' + outputRoot);
  const originalEvidence = resolve(start.originalEvidence), hostDir = join(originalEvidence, 'host');
  if (start.seed.items.forget.id !== start.itemId) throw Error('Elapsed-retention start record does not bind the seeded Forget item.');
  if (resolve(start.seed.evidenceRoot.path) !== originalEvidence || resolve(start.seed.profile.path) !== resolve(hostDir)) throw Error('Elapsed-retention seed paths do not identify the original evidence profile.');
  const evidenceStat = await lstat(originalEvidence, {bigint: true}), profileStat = await lstat(hostDir, {bigint: true});
  if (String(evidenceStat.dev) !== start.seed.evidenceRoot.dev || String(evidenceStat.ino) !== start.seed.evidenceRoot.ino || String(profileStat.dev) !== start.seed.profile.dev || String(profileStat.ino) !== start.seed.profile.ino) throw Error('Elapsed-retention original evidence/profile identity changed.');
  if (resolve(custody.file) !== resolve(join(start.preservedFixture, 'pre-purge-harness.sqlite'))) throw Error('Pre-purge backup custody file mismatch.');
  const installerBytes = await verifyFile(start.installer.path, start.installer, 'Elapsed-retention installer');
  const backupBytes = await verifyFile(custody.file, custody, 'Elapsed-retention pre-purge backup');
  if (!custody.containsForgetItemText || !backupBytes.includes(FORGET_TEXT)) throw Error('The pre-purge backup does not contain the retained memory bytes needed for replay proof.');
  await mkdir(outputRoot);
  const receiptPath = join(outputRoot, 'm05-elapsed-retention-final.json');
  const receipt: Record<string, unknown> = {schemaVersion: 1, status: 'RUNNING', startedAt, itemId: start.itemId, eligibleAfter: start.eligibleAfter, installerSha256: sha256(installerBytes), backupSha256: sha256(backupBytes), backupScope: 'post-Forget pre-purge SQLite bytes; retained local copies are present and the deletion fence is external'};
  try {
    const installed = await installElapsedBuild(outputRoot, start.installer.path), executable = installed.executable;
    receipt.beforeFirstRestart = await inspectStatic(hostDir, start);
    receipt.pinnedReaderElapsedRestart = await runPinnedReaderPurgePass(executable, originalEvidence, hostDir, start);
    await runInstalledPurgePass(executable, originalEvidence, start, 'first elapsed restart after reader release');
    const first = await inspectStatic(hostDir, start);
    assertPurgedInspection(first, 'first elapsed restart purge after reader release');
    receipt.firstElapsedRestart = {...first, installedRestart: true, noRecallInReview: true, productionSchedulerWaitMs: 75000};
    await checkpointHost(hostDir);
    await copyFile(join(hostDir, 'harness.sqlite'), join(outputRoot, 'post-first-purge-harness.sqlite'));
    await rm(join(hostDir, 'harness.sqlite-wal'), {force: true});
    await rm(join(hostDir, 'harness.sqlite-shm'), {force: true});
    await copyFile(custody.file, join(hostDir, 'harness.sqlite'));
    await runInstalledPurgePass(executable, originalEvidence, start, 'old backup replay restart');
    const replay = await inspectStatic(hostDir, start);
    assertPurgedInspection(replay, 'old backup replay purge');
    receipt.oldBackupReplay = {...replay, installedRestart: true, noRecallInReview: true, replayedBackupSha256: sha256(backupBytes), resurrection: false, productionSchedulerWaitMs: 75000};
    await checkpointHost(hostDir);
    await copyFile(join(hostDir, 'harness.sqlite'), join(outputRoot, 'post-replay-purge-harness.sqlite'));
    receipt.cleanup = await uninstallElapsedBuild(installed.installDirectory, outputRoot);
    receipt.status = 'PASS';
    receipt.finishedAt = new Date().toISOString();
    await writeFile(receiptPath, JSON.stringify(receipt, null, 2) + '\n', 'utf8');
    return receipt;
  } catch (error) {
    try { if (existsSync(join(outputRoot, 'installed', 'Uninstall Gen V1.exe'))) receipt.cleanup = await uninstallElapsedBuild(join(outputRoot, 'installed'), outputRoot); } catch (cleanupError) { receipt.cleanupError = cleanupError instanceof Error ? cleanupError.message : 'Owned cleanup failed.'; }
    receipt.status = 'FAIL';
    receipt.error = error instanceof Error ? error.message : 'Elapsed-retention proof failed.';
    receipt.finishedAt = new Date().toISOString();
    await writeFile(receiptPath, JSON.stringify(receipt, null, 2) + '\n', 'utf8');
    throw error;
  }
}
if (process.argv[1] && resolve(process.argv[1]).endsWith('verify-m05-elapsed-retention.ts')) {
  verifyM05ElapsedRetention(process.argv[2], process.argv[3], process.argv[4]).then(receipt => console.log(JSON.stringify({status: receipt.status, output: process.argv[4] ?? 'C:/m05-elapsed-retention-final-proof'}, null, 2)), error => { console.error(error instanceof Error ? error.message : error); process.exitCode = 1; });
}
