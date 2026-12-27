import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { WORKSPACE_EXECUTE_NO_NETWORK, type ExecutionProfileV1 } from '../packages/contracts/execution-profile.ts';
import {
  digestFileSha256, evaluateExecution, type ExecutionBackend,
} from '../packages/core/execution-policy.ts';
import { createProjectTrust } from '../packages/core/project-trust.ts';

const roots: string[] = [];
const foreignPlatform = process.platform === 'win32' ? 'linux' : 'win32';
const flags = {
  HARNESS_FLAG_SECURITY_EXECUTION_PROFILES_V1: '1',
  HARNESS_FLAG_SECURITY_PROJECT_TRUST_V1: '1',
};
afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })));
});

// These doubles test admission only. They do not certify a native launcher.
function backend(platform: string, proofPlatform: string): ExecutionBackend {
  return {
    backendId: 'fixture-backend', platform, installed: true, approved: true,
    proof: {
      platformProofRef: 'fixture-proof', platform: proofPlatform, status: 'PASS',
      recordedAt: '2026-11-17T00:00:00.000Z',
    },
    launch: async () => ({ id: 'fixture-handle', terminate: async () => {} }),
  };
}
async function evaluate(candidate: ExecutionBackend) {
  const root = await mkdtemp(join(tmpdir(), 'platform-proof-'));
  roots.push(root);
  const executable = join(root, 'fixture-tool.txt');
  await writeFile(executable, 'fixture executable bytes');
  const trust = await createProjectTrust({
    trustId: 'fixture-trust', rootPath: root,
    approvedFiles: [{ path: 'fixture-tool.txt', kind: 'executable' }],
    scope: { read: true, write: false, network: 'none' }, decision: 'trusted',
  });
  const profile: ExecutionProfileV1 = {
    profileId: WORKSPACE_EXECUTE_NO_NETWORK, version: 1,
    backendId: 'fixture-backend', capabilities: ['process.execute', 'fs.read'],
    readRoots: [root], writeRoots: [], networkPolicy: { mode: 'none' }, secretRefs: [],
    executableAllowlist: [{ executableSha256: await digestFileSha256(executable), argv: [] }],
    platformProofRef: 'fixture-proof',
  };
  const decision = await evaluateExecution({
    profile, request: { kind: 'executable', executable, argv: [], cwd: root },
    trust, trustRootPath: root, approvedBackendId: 'fixture-backend',
    backends: [candidate], env: flags,
  });
  return { decision, executable, root };
}

const mismatches = [
  { name: 'proof belongs to a different platform', backendPlatform: process.platform, proofPlatform: foreignPlatform },
  { name: 'backend and proof belong to a different host platform', backendPlatform: foreignPlatform, proofPlatform: foreignPlatform },
  { name: 'backend belongs to a different platform', backendPlatform: foreignPlatform, proofPlatform: process.platform },
];

describe('M03 platform proof binding at execution boundaries', () => {
  for (const mismatch of mismatches) {
    it(`blocks an execution decision when the ${mismatch.name}`, async () => {
      const { decision } = await evaluate(backend(mismatch.backendPlatform, mismatch.proofPlatform));
      expect(decision).toMatchObject({ status: 'BLOCKED', code: 'PLATFORM_PROOF_REQUIRED' });
    });
  }

  it('preserves matching host platform admission with canonical roots and identities exposed', async () => {
    const { decision, executable, root } = await evaluate(backend(process.platform, process.platform));
    expect(decision.status).toBe('ALLOW');
    if (decision.status !== 'ALLOW') return;
    const canonicalRoot = await realpath(root);
    expect(decision.launch.executable).toBe(await realpath(executable));
    expect(decision.launch.cwd).toBe(canonicalRoot);
    expect(decision.launch.readRoots).toEqual([canonicalRoot]);
    expect(decision.launch.executableIdentity).toEqual({ dev: expect.any(String), ino: expect.any(String) });
    expect(decision.launch.rootIdentities).toEqual([expect.objectContaining({ canonicalPath: canonicalRoot, dev: expect.any(String), ino: expect.any(String) })]);
  });
});
