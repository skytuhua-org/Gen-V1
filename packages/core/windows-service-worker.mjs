import { spawn, spawnSync } from 'node:child_process';
import { closeSync, createWriteStream, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const specPath = process.argv[2];
if (!specPath) {
  console.error('usage: node windows-service-worker.mjs <spec.json>');
  process.exit(2);
}

const spec = JSON.parse(readFileSync(specPath, 'utf8'));
const now = () => new Date().toISOString();
const writeJson = (path, value) => {
  mkdirSync(dirname(path), { recursive: true });
  const temporary = `${path}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`);
  // Windows rename does not reliably replace an existing destination. Missing
  // or malformed status is unproven evidence, never success.
  rmSync(path, { force: true });
  renameSync(temporary, path);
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
let finished = false;
let termination = 'NONE';
let stopRequested = false;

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
const runTeardown = () => {
  if (!spec.teardown || typeof spec.teardown !== 'object') return null;
  const stdoutFile = join(dirname(receiptPath), 'teardown-stdout.bin');
  const stderrFile = join(dirname(receiptPath), 'teardown-stderr.bin');
  rmSync(stdoutFile, { force: true });
  rmSync(stderrFile, { force: true });
  try {
    const timeoutMs = Math.max(1, Math.min(Number.isSafeInteger(spec.teardown.timeoutMs) ? spec.teardown.timeoutMs : 30_000, 120_000));
    const result = spawnSync(spec.teardown.executable, Array.isArray(spec.teardown.argv) ? spec.teardown.argv.map(String) : [], {
      cwd: spec.teardown.cwd,
      env: { ...process.env, ...(spec.teardown.environment ?? {}) },
      shell: false,
      windowsHide: true,
      timeout: timeoutMs,
      maxBuffer: 1024 * 1024,
    });
    appendBytes(stdoutFile, result.stdout);
    appendBytes(stderrFile, result.stderr);
    const error = result.error instanceof Error ? result.error.message : null;
    return {
      confirmed: !error && result.status === 0,
      exitCode: typeof result.status === 'number' ? result.status : null,
      signal: result.signal ?? null,
      ...(error ? { error } : {}),
    };
  } catch (error) {
    return { confirmed: false, exitCode: null, signal: null, error: error instanceof Error ? error.message : String(error) };
  }
};
const finish = (exitCode, signal, reason) => {
  if (finished) return;
  finished = true;
  clearInterval(poller);
  void outputClosed.then(() => {
    const teardown = runTeardown();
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
try {
  child = spawn(spec.executable, spec.argv, {
    cwd: spec.cwd,
    env: { ...process.env, ...(spec.environment ?? {}) },
    shell: false,
    windowsHide: true,
    detached: false,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
} catch (error) {
  writeJson(receiptPath, {
    specDigest: spec.specDigest, workerPid: process.pid, childPid: null,
    exitCode: null, signal: null, termination: 'SPAWN_ERROR', observedAt: now(), stopAcknowledged: false,
    error: error instanceof Error ? error.message : String(error),
  });
  process.exit(1);
}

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
const stdoutStream = createWriteStream(stdoutPath);
const stderrStream = createWriteStream(stderrPath);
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

const poller = setInterval(() => {
  if (finished) return;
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
  // A running/stopping row without a fresh heartbeat is stale evidence after
  // a supervisor or OS boundary; never let it masquerade as a live process.
  if (startedAtIso && Date.now() - lastHeartbeatMs >= 1_000) {
    lastHeartbeatMs = Date.now();
    writeJson(statusPath, {
      state: termination === 'NONE' ? 'running' : 'stopping', specDigest: spec.specDigest, workerPid: process.pid, childPid: child?.pid ?? null,
      startedAt: startedAtIso, updatedAt: now(), stopAcknowledged: false,
    });
  }
}, 100);
