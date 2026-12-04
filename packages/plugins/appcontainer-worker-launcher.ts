import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {dirname, resolve} from 'node:path';
import {HarnessError} from '../contracts/index.ts';
import type {WorkerFrameV1} from '../contracts/plugin-worker.ts';
import type {WindowsAppContainerBackend} from '../core/windows-appcontainer-backend.ts';
import type {WindowsAppContainerHostConfig} from '../core/windows-appcontainer-host-config.ts';
import {WorkerFrameDecoder, assertWritableNamespaceDisjoint, encodeWorkerFrame, type WorkerExit, type WorkerLauncher, type WorkerTransport} from './isolated-host.ts';

/** Production M13 worker launcher bound to one composed windows-appcontainer-v1
 * backend. Each generation runs the operator-approved, self-contained worker
 * bundle under the operator-approved Node runtime inside a fresh zero-capability
 * AppContainer: read-only package directory and bundle directory, writable
 * private data directory, networkPolicy none. WorkerFrameV1 frames travel on
 * the launcher-forwarded stdin and the confined stdout; terminate() kills the
 * launcher tree and resolves true only when the backend confirmed the job is
 * empty and its grants/profile were cleaned up. There is no direct-spawn path. */
export function createAppContainerWorkerLauncher(backend: WindowsAppContainerBackend, worker: NonNullable<WindowsAppContainerHostConfig['worker']>, genVersion: string): WorkerLauncher {
  return {async launch(spec) {
    const entry = resolve(worker.entryPath), node = resolve(worker.nodePath);
    await assertWritableNamespaceDisjoint([spec.packageDir, dirname(entry)], [spec.dataDir]);
    const sha = async (path: string) => createHash('sha256').update(await readFile(path)).digest('hex');
    if (await sha(entry) !== worker.entrySha256 || await sha(node) !== worker.nodeSha256) throw new HarnessError('EXECUTION_BINDING_CHANGED', 'The confined worker entry or Node runtime changed since approval.');
    const controller = new AbortController();
    const {launched, stdin, stdout} = await backend.launchInteractive({
      profileId: 'PLUGIN_ISOLATED_WORKER', profileVersion: 1, executable: node, executableSha256: worker.nodeSha256,
      argv: ['--preserve-symlinks', '--preserve-symlinks-main', entry, spec.packageDir, spec.dataDir, genVersion],
      cwd: spec.dataDir, readRoots: [spec.packageDir, dirname(entry)], writeRoots: [spec.dataDir], networkPolicy: {mode: 'none'}, secretRefs: [],
      environment: Object.fromEntries(Object.entries(spec.env).filter((entry): entry is [string, string] => typeof entry[1] === 'string' && /^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(entry[0]))),
      timeoutMs: 24 * 60 * 60 * 1000, rootIdentities: [], executableIdentity: {dev: '', ino: ''}, signal: controller.signal, assertCurrent: () => backend.assertCurrent(),
    });
    return new AppContainerWorkerTransport(launched, stdin, stdout, controller, () => backend.assertCurrent());
  }};
}

class AppContainerWorkerTransport implements WorkerTransport {
  private frameHandler: ((frame: WorkerFrameV1) => void) | undefined;
  private exitHandler: ((exit: WorkerExit) => void) | undefined;
  private exitInfo: WorkerExit | undefined;
  private naturalExit: WorkerExit | undefined;
  private termination: Promise<boolean> | undefined;
  constructor(private readonly launched: Awaited<ReturnType<WindowsAppContainerBackend['launchInteractive']>>['launched'], private readonly stdin: NodeJS.WritableStream, stdout: NodeJS.ReadableStream, private readonly controller: AbortController, private readonly assertCurrent: () => void) {
    const decoder = new WorkerFrameDecoder();
    stdout.on('data', (chunk: Buffer) => {
      let frames: WorkerFrameV1[];
      try { frames = decoder.push(chunk); } catch { void this.terminate(); return; }
      for (const frame of frames) this.frameHandler?.(frame);
    });
    stdin.on('error', () => {});
    // Any exit (natural, graceful SHUTDOWN or killed) runs the backend cleanup
    // (ACL/profile restore, staging removal) before the exit is reported, so a
    // session that stops without terminate() still leaves nothing behind. An
    // exit whose cleanup failed is reported with cleanupConfirmed:false.
    void launched.wait()
      .then(result => ({code: result.exitCode, signal: result.termination === 'NONE' ? null : result.termination}), () => ({code: null, signal: null}))
      .then(async exit => { this.naturalExit = exit; this.exited(await this.terminate() ? exit : {...exit, cleanupConfirmed: false}); });
  }
  private exited(exit: WorkerExit): void { if (this.exitInfo) return; this.exitInfo = exit; this.exitHandler?.(exit); }
  send(frame: WorkerFrameV1): void {
    if (this.exitInfo || this.naturalExit) throw new HarnessError('WORKER_EXITED', 'The isolated extension exited.');
    this.assertCurrent();
    this.stdin.write(encodeWorkerFrame(frame));
  }
  onFrame(handler: (frame: WorkerFrameV1) => void): void { this.frameHandler = handler; }
  onExit(handler: (exit: WorkerExit) => void): void { this.exitHandler = handler; if (this.exitInfo) handler(this.exitInfo); }
  /** Resolves true only after the backend confirmed tree exit and cleanup; an
   * unconfirmed attempt resolves false and is not memoised, so it can be retried. */
  terminate(): Promise<boolean> {
    return this.termination ??= (async () => {
      if (!this.naturalExit) this.controller.abort();
      try { await this.launched.terminate(); } catch { this.termination = undefined; return false; }
      this.exited(this.naturalExit ?? {code: null, signal: 'SIGKILL'});
      return true;
    })();
  }
}
