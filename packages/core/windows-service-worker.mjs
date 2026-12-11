import { spawn } from 'node:child_process';
import { closeSync, createWriteStream, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const mode = process.argv[2];
if (mode === '--bootstrap') {
  const bootstrapSpecPath = process.argv[3];
  if (!bootstrapSpecPath) {
    console.error('usage: node windows-service-worker.mjs --bootstrap <spec.json>');
    process.exit(2);
  }
  // Task Scheduler terminates the direct task process when its service stops.
  // The registered task is therefore only a bootstrap boundary: exit it after
  // spawning the exact owned worker as a detached same-user process. The worker
  // remains fully represented by its digest-bound status/receipt files.
  const worker = spawn(process.execPath, [fileURLToPath(import.meta.url), '--worker', bootstrapSpecPath], {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
  });
  const bootstrapExit = await new Promise(resolve => {
    let settled = false;
    const settle = value => {
      if (!settled) {
        settled = true;
        resolve(value);
      }
    };
    worker.once('error', error => {
      console.error(`service worker bootstrap failed: ${error instanceof Error ? error.message : String(error)}`);
      settle(1);
    });
    worker.once('spawn', () => {
      worker.unref();
      settle(0);
    });
    setTimeout(() => settle(1), 5_000).unref();
  });
  process.exit(bootstrapExit);
}

const specPath = mode === '--worker' ? process.argv[3] : mode;
if (!specPath) {
  console.error('usage: node windows-service-worker.mjs [--worker] <spec.json>');
  process.exit(2);
}

const spec = JSON.parse(readFileSync(specPath, 'utf8'));
const now = () => new Date().toISOString();
const renameReplacing = (temporary, path) => {
  let lastError;
  for (let attempt = 0; attempt < 50; attempt += 1) {
    try { renameSync(temporary, path); return; } catch (error) {
      lastError = error;
      if (!['EPERM', 'EBUSY', 'EACCES'].includes(error?.code)) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2);
    }
  }
  throw lastError;
};
const writeJson = (path, value) => {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`);
  // Keep the prior destination until replacement; transient Windows sharing
  // violations are retried rather than creating a missing-status window.
  renameReplacing(temporary, path);
};
const appendLine = (path, line) => {
  mkdirSync(dirname(path), { recursive: true });
  const fd = openSync(path, 'a');
  try { writeFileSync(fd, `${line}\n`); } finally { closeSync(fd); }
};

const statusPath = spec.statusPath;
const receiptPath = spec.receiptPath;
const stopPath = spec.stopPath;
const stdoutPath = spec.stdoutPath;
const stderrPath = spec.stderrPath;
const deadlineMs = spec.deadlineMs;
let child = null;
let finishing = false;
let finalWritten = false;
let termination = 'NONE';
let stopRequested = false;

// The scheduler task root exits immediately, so Task Scheduler's own
// multiple-instance state cannot prevent a manual or accidental second /Run.
// Claim an atomic per-job instance file before writing any evidence or opening
// output. The file is deliberately retained after normal exit as terminal
// no-replay evidence; a stale lock after a crash also fails closed and never
// authorizes replacement output or a replayed payload.
const instanceLockPath = join(dirname(statusPath), 'worker-instance.lock');
let instanceLockFd = null;
try {
  instanceLockFd = openSync(instanceLockPath, 'wx');
  writeFileSync(instanceLockFd, `${process.pid}\n`);
} catch {
  process.exit(73);
}
process.once('exit', () => {
  try { if (instanceLockFd !== null) closeSync(instanceLockFd); } catch { /* best effort at process exit */ }
});

writeJson(statusPath, {
  state: 'prepared', specDigest: spec.specDigest, workerPid: process.pid, childPid: null,
  startedAt: null, updatedAt: now(), stopAcknowledged: false,
});

const outputErrors = [];
let outputClosed = Promise.resolve();
const appendBytes = (path, bytes) => {
  mkdirSync(dirname(path), { recursive: true });
  const fd = openSync(path, 'a');
  try { if (bytes?.length) writeFileSync(fd, bytes); } finally { closeSync(fd); }
};
const runTeardown = () => new Promise(resolve => {
  if (!spec.teardown || typeof spec.teardown !== 'object') return resolve(null);
  const stdoutFile = join(dirname(receiptPath), 'teardown-stdout.bin');
  const stderrFile = join(dirname(receiptPath), 'teardown-stderr.bin');
  rmSync(stdoutFile, { force: true });
  rmSync(stderrFile, { force: true });
  const timeoutMs = Math.max(1, Math.min(Number.isSafeInteger(spec.teardown.timeoutMs) ? spec.teardown.timeoutMs : 30_000, 120_000));
  const stdoutChunks = [], stderrChunks = [];
  let stdoutBytes = 0, stderrBytes = 0, timedOut = false, settled = false;
  const appendChunk = (streamName, chunk) => {
    const chunks = streamName === 'stdout' ? stdoutChunks : stderrChunks;
    let used = streamName === 'stdout' ? stdoutBytes : stderrBytes;
    const remaining = 1024 * 1024 - used;
    if (remaining > 0) chunks.push(chunk.subarray(0, remaining));
    used += chunk.length;
    if (streamName === 'stdout') stdoutBytes = used; else stderrBytes = used;
  };
  const complete = result => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    appendBytes(stdoutFile, Buffer.concat(stdoutChunks));
    appendBytes(stderrFile, Buffer.concat(stderrChunks));
    resolve(result);
  };
  let timer;
  let teardownChild;
  try {
    teardownChild = spawn(spec.teardown.executable, Array.isArray(spec.teardown.argv) ? spec.teardown.argv.map(String) : [], {
      cwd: spec.teardown.cwd,
      env: { ...process.env, ...(spec.teardown.environment ?? {}) },
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (error) {
    resolve({ confirmed: false, exitCode: null, signal: null, error: error instanceof Error ? error.message : String(error) });
    return;
  }
  teardownChild.stdout.on('data', chunk => appendChunk('stdout', chunk));
  teardownChild.stderr.on('data', chunk => appendChunk('stderr', chunk));
  timer = setTimeout(() => {
    timedOut = true;
    try { teardownChild.kill(); } catch { /* close handles the bounded outcome */ }
  }, timeoutMs);
  teardownChild.once('error', error => complete({ confirmed: false, exitCode: null, signal: null, error: error instanceof Error ? error.message : String(error) }));
  teardownChild.once('close', (exitCode, signal) => complete({
    confirmed: !timedOut && exitCode === 0,
    exitCode: typeof exitCode === 'number' ? exitCode : null,
    signal: signal ?? null,
    ...(timedOut ? { error: `Teardown exceeded ${timeoutMs} ms` } : {}),
  }));
});
const finish = (exitCode, signal, reason) => {
  if (finishing || finalWritten) return;
  finishing = true;
  void outputClosed.then(async () => {
    const teardown = await runTeardown();
    const observedAt = now();
    const captureFailed = outputErrors.length > 0;
    const finalReason = captureFailed && reason === 'NONE' ? 'SPAWN_ERROR' : reason;
    writeJson(receiptPath, {
      specDigest: spec.specDigest, workerPid: process.pid, childPid: child?.pid ?? null,
      exitCode, signal: signal ?? null, termination: finalReason, observedAt,
      stopAcknowledged: stopRequested,
      ...(captureFailed ? { outputError: outputErrors.join('; ') } : {}),
      ...(teardown ? { teardownConfirmed: teardown.confirmed, teardownExitCode: teardown.exitCode, teardownSignal: teardown.signal, ...(teardown.error ? { teardownError: teardown.error } : {}) } : {}),
    });
    writeJson(statusPath, {
      state: 'exited', specDigest: spec.specDigest, workerPid: process.pid, childPid: child?.pid ?? null,
      startedAt: startedAtIso, updatedAt: observedAt, stopAcknowledged: stopRequested,
      exitCode, termination: finalReason,
    });
    finalWritten = true;
    clearInterval(poller);
    // Do not call process.exit here: the terminal status is written only after
    // stdout/stderr file streams finish, then the event loop drains naturally.
    process.exitCode = captureFailed || teardown?.confirmed === false ? 1 : exitCode ?? 1;
  });
};

const terminateTree = () => {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
  const taskkill = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe');
  try {
    const killer = spawn(taskkill, ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, shell: false, stdio: 'ignore' });
    killer.once('error', () => { try { child.kill(); } catch { /* late exit */ } });
  } catch {
    try { child.kill(); } catch { /* late exit */ }
  }
};

let startedAtIso = null;
let lastHeartbeatMs = 0;
const stopBeforeStart = existsSync(stopPath);
if (stopBeforeStart) {
  stopRequested = true;
  termination = 'CANCELLED';
}
try {
  child = stopBeforeStart ? null : spawn(spec.executable, spec.argv, {
    cwd: spec.cwd,
    env: { ...process.env, ...(spec.environment ?? {}) },
    shell: false,
    windowsHide: true,
    detached: false,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (stopBeforeStart) finish(null, null, 'CANCELLED');
} catch (error) {
  writeJson(receiptPath, {
    specDigest: spec.specDigest, workerPid: process.pid, childPid: null,
    exitCode: null, signal: null, termination: 'SPAWN_ERROR', observedAt: now(), stopAcknowledged: false,
    error: error instanceof Error ? error.message : String(error),
  });
  process.exit(1);
}

if (child) {
child.once('error', error => {
    appendLine(stderrPath, `[service-worker spawn error] ${error instanceof Error ? error.message : String(error)}`);
    finish(null, null, 'SPAWN_ERROR');
  });
  child.once('spawn', () => {
    startedAtIso = now();
    writeJson(statusPath, {
      state: 'running', specDigest: spec.specDigest, workerPid: process.pid, childPid: child.pid ?? null,
      startedAt: startedAtIso, updatedAt: startedAtIso, stopAcknowledged: false,
    });
  });
  const stdoutStream = createWriteStream(stdoutPath, { flags: 'a' });
  const stderrStream = createWriteStream(stderrPath, { flags: 'a' });
  const streamClosed = (stream, label) => new Promise(resolve => {
    stream.once('error', error => {
      outputErrors.push(`${label}: ${error instanceof Error ? error.message : String(error)}`);
      resolve();
    });
    stream.once('finish', resolve);
  });
  outputClosed = Promise.all([streamClosed(stdoutStream, 'stdout'), streamClosed(stderrStream, 'stderr')]);
  child.stdout.pipe(stdoutStream);
  child.stderr.pipe(stderrStream);
  child.once('close', (exitCode, signal) => {
    const reason = termination !== 'NONE' ? termination : 'NONE';
    finish(exitCode, signal, reason);
  });
}

const poller = setInterval(() => {
  if (finalWritten) return;
  if (!finishing) {
    if (existsSync(stopPath)) {
      if (!stopRequested) {
        stopRequested = true;
        termination = 'CANCELLED';
        terminateTree();
      }
    } else if (Number.isSafeInteger(deadlineMs) && Date.now() >= deadlineMs && termination === 'NONE') {
      termination = 'TIMEOUT';
      terminateTree();
    }
  }
  // A running/stopping/finishing row without a fresh heartbeat is stale
  // evidence after a supervisor or OS boundary. Teardown is asynchronous so
  // this heartbeat remains live while bounded cleanup completes.
  if (startedAtIso && Date.now() - lastHeartbeatMs >= 1_000) {
    lastHeartbeatMs = Date.now();
    writeJson(statusPath, {
      state: finishing ? 'finishing' : termination === 'NONE' ? 'running' : 'stopping', specDigest: spec.specDigest, workerPid: process.pid, childPid: child?.pid ?? null,
      startedAt: startedAtIso, updatedAt: now(), stopAcknowledged: stopRequested,
    });
  }
}, 100);
