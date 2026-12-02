import {createHash} from 'node:crypto';
import {existsSync, readFileSync} from 'node:fs';
import {release} from 'node:os';
import {isAbsolute} from 'node:path';
import {z} from 'zod';
import type {PlatformProof} from './execution-policy.ts';
import {createWindowsAppContainerBackend, windowsAppContainerConfigurationSha256, WINDOWS_APPCONTAINER_BACKEND_ID, type WindowsAppContainerBackend} from './windows-appcontainer-backend.ts';

/** Host/operator-owned composition for the windows-appcontainer-v1 backend.
 *
 * Nothing in the repository authorises a backend. The host constructs one only
 * when the operator supplies BOTH:
 *  - HARNESS_APPROVED_BACKEND_ID=windows-appcontainer-v1, and
 *  - HARNESS_M03_APPCONTAINER_CONFIG=<absolute path to an operator-owned JSON
 *    file outside the repository> whose exact fields match the installed
 *    launcher bytes, the host OS release and the PASS platform proof the
 *    operator accepted (`approved: true` is the operator's explicit decision).
 * Any absent, malformed, ambiguous or mismatched input yields no backend and a
 * recorded hold; there is no default, no inference from the model or project,
 * and no fallback. networkPolicy stays `none`; allowlists fail closed in the
 * backend itself. */

const sha256 = z.string().regex(/^[a-f0-9]{64}$/);
const gitObject = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/);
const absolutePath = z.string().min(3).max(1024).refine(value => isAbsolute(value) && !value.includes('\0'), 'must be an absolute path');

export const windowsAppContainerHostConfigSchema = z.strictObject({
  version: z.literal(1),
  approved: z.literal(true),
  stagingRoot: absolutePath,
  approvedConfiguration: z.strictObject({
    backendId: z.literal(WINDOWS_APPCONTAINER_BACKEND_ID),
    launcherPath: absolutePath,
    launcherSha256: sha256,
    launcherSourceBlobSha: gitObject,
    backendSourceBlobSha: gitObject,
    proofScriptBlobSha: gitObject,
    osRelease: z.string().min(1).max(64),
    platformProofRef: z.string().min(1).max(256),
  }),
  proof: z.strictObject({
    platformProofRef: z.string().min(1).max(256),
    platform: z.literal('win32'),
    status: z.literal('PASS'),
    recordedAt: z.string().datetime(),
    backendId: z.literal(WINDOWS_APPCONTAINER_BACKEND_ID),
    backendConfigurationSha256: sha256,
    backendSourceBlobSha: gitObject,
    proofScriptBlobSha: gitObject,
    evidenceRef: z.string().max(512).optional(),
  }),
  /** Optional confined plug-in worker binding. Without it the isolated lane keeps
   * HOLD_BACKEND_LAUNCH_BINDING. The entry must be a self-contained bundle. */
  worker: z.strictObject({
    entryPath: absolutePath,
    entrySha256: sha256,
    nodePath: absolutePath,
    nodeSha256: sha256,
  }).optional(),
});
export type WindowsAppContainerHostConfig = z.infer<typeof windowsAppContainerHostConfigSchema>;

export type WindowsAppContainerHostHold =
  | 'NOT_CONFIGURED' | 'APPROVED_ID_MISMATCH' | 'CONFIG_UNREADABLE' | 'CONFIG_INVALID'
  | 'UNSUPPORTED_PLATFORM' | 'LAUNCHER_MISSING' | 'LAUNCHER_DIGEST_MISMATCH' | 'OS_RELEASE_MISMATCH'
  | 'PROOF_BINDING_MISMATCH' | 'WORKER_DIGEST_MISMATCH' | 'BACKEND_REJECTED';

export type WindowsAppContainerHostComposition =
  | {status: 'COMPOSED'; approvedBackendId: typeof WINDOWS_APPCONTAINER_BACKEND_ID; backend: WindowsAppContainerBackend; config: WindowsAppContainerHostConfig}
  | {status: 'HELD'; hold: WindowsAppContainerHostHold; reason: string};

const held = (hold: WindowsAppContainerHostHold, reason: string): WindowsAppContainerHostComposition => ({status: 'HELD', hold, reason});
const fileSha256 = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');

export interface WindowsAppContainerHostIo {readConfig(path: string): string; fileSha256(path: string): string; exists(path: string): boolean; osRelease(): string; platform(): NodeJS.Platform}
const defaultIo: WindowsAppContainerHostIo = {readConfig: path => readFileSync(path, 'utf8'), fileSha256, exists: existsSync, osRelease: release, platform: () => process.platform};

/** Composes at most one backend from explicit operator input. Unrelated
 * approvedBackendId values (for example the Docker lane) are left untouched. */
export function composeWindowsAppContainerHost(env: NodeJS.ProcessEnv, io: WindowsAppContainerHostIo = defaultIo): WindowsAppContainerHostComposition {
  const configPath = env.HARNESS_M03_APPCONTAINER_CONFIG?.trim(), approvedId = env.HARNESS_APPROVED_BACKEND_ID?.trim();
  if (!configPath && !approvedId) return held('NOT_CONFIGURED', 'No operator AppContainer backend configuration was supplied; executable stages stay disabled.');
  if (approvedId !== WINDOWS_APPCONTAINER_BACKEND_ID || !configPath) return held('APPROVED_ID_MISMATCH', 'HARNESS_APPROVED_BACKEND_ID and HARNESS_M03_APPCONTAINER_CONFIG must both name the windows-appcontainer-v1 backend.');
  if (io.platform() !== 'win32') return held('UNSUPPORTED_PLATFORM', 'The AppContainer backend only exists on Windows.');
  if (!isAbsolute(configPath)) return held('CONFIG_INVALID', 'HARNESS_M03_APPCONTAINER_CONFIG must be an absolute path.');
  let raw: unknown;
  try { raw = JSON.parse(io.readConfig(configPath)); } catch { return held('CONFIG_UNREADABLE', 'The operator AppContainer configuration could not be read as JSON.'); }
  const parsed = windowsAppContainerHostConfigSchema.safeParse(raw);
  if (!parsed.success) return held('CONFIG_INVALID', 'The operator AppContainer configuration does not match the exact schema.');
  const config = parsed.data, approved = config.approvedConfiguration;
  if (!io.exists(approved.launcherPath)) return held('LAUNCHER_MISSING', 'The approved AppContainer launcher is not installed at the configured path.');
  if (io.fileSha256(approved.launcherPath) !== approved.launcherSha256) return held('LAUNCHER_DIGEST_MISMATCH', 'The installed AppContainer launcher bytes do not match the approved digest.');
  if (io.osRelease() !== approved.osRelease) return held('OS_RELEASE_MISMATCH', 'The host OS release differs from the release the proof was recorded on.');
  const proof = config.proof;
  if (proof.platformProofRef !== approved.platformProofRef || proof.backendSourceBlobSha !== approved.backendSourceBlobSha || proof.proofScriptBlobSha !== approved.proofScriptBlobSha || proof.backendConfigurationSha256 !== windowsAppContainerConfigurationSha256(approved))
    return held('PROOF_BINDING_MISMATCH', 'The supplied PASS proof is not bound to the exact approved launcher configuration.');
  if (config.worker && (!io.exists(config.worker.entryPath) || !io.exists(config.worker.nodePath) || io.fileSha256(config.worker.entryPath) !== config.worker.entrySha256 || io.fileSha256(config.worker.nodePath) !== config.worker.nodeSha256))
    return held('WORKER_DIGEST_MISMATCH', 'The configured confined worker entry or Node runtime does not match its approved digest.');
  try {
    const backend = createWindowsAppContainerBackend({backendId: WINDOWS_APPCONTAINER_BACKEND_ID, launcherPath: approved.launcherPath, stagingRoot: config.stagingRoot, installed: true, approved: config.approved, proof: proof as PlatformProof, approvedConfiguration: approved});
    return {status: 'COMPOSED', approvedBackendId: WINDOWS_APPCONTAINER_BACKEND_ID, backend, config};
  } catch (error) {
    return held('BACKEND_REJECTED', error instanceof Error ? error.message : 'The AppContainer backend rejected the configuration.');
  }
}
