import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {realpath, writeFile} from 'node:fs/promises';
import {isAbsolute, join, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {packageContentManifest, verifyInstalledDesktop, type InstalledVerifierBuildBinding} from './verify-installed-desktop.ts';
import {seedInstalledWorkbenchProfile, verifyInstalledWorkbenchUI, observeInstalledWorkbenchStorage, opencodeWorkbenchProvider, type InstalledWorkbenchObservation, type InstalledWorkbenchSeed} from './installed-workbench-provider-dispatch.ts';
import {startOwnedProviderFixture} from './owned-opencode-fixture.ts';

const firstFixtureResponse = 'Owned fixture first response complete.';
const queuedFixtureResponse = 'Owned provider fixture accepted the queued workbench source context.';

async function hashFile(path: string) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

export async function runM15ProviderDispatchVerification(input: {setup: string; unpacked: string}) {
  if (process.platform !== 'win32' || process.arch !== 'x64') throw Error('M15 provider dispatch verification requires Windows x64.');
  if (!isAbsolute(input.setup) || !isAbsolute(input.unpacked)) throw Error('Pass absolute installer and expected unpacked-directory paths.');
  const setup = await realpath(input.setup), unpacked = await realpath(input.unpacked);
  const harnessSourceSha = execFileSync('git', ['rev-parse', 'HEAD'], {cwd: process.cwd(), encoding: 'utf8'}).trim();
  const productSourceSha = process.env.M15_PRODUCT_SOURCE_SHA ?? harnessSourceSha;
  if (!/^[0-9a-f]{40}$/.test(harnessSourceSha) || !/^[0-9a-f]{40}$/.test(productSourceSha)) throw Error('Could not bind verification to the checked-out source SHA.');
  const installerSha256 = await hashFile(setup), expected = await packageContentManifest(unpacked);
  const binding: InstalledVerifierBuildBinding = {
    reference: 'local-owned-m15-provider-verification:' + productSourceSha + ':' + installerSha256.slice(0, 16),
    sourceSha: productSourceSha, installerSha256, payloadSha256: expected.sha256,
  };

  let seed: InstalledWorkbenchSeed | undefined;
  const observations: InstalledWorkbenchObservation[] = [];
  const preseedRoot = resolve('.harness-m15-provider-fixture-' + Date.now());
  const fixture = await startOwnedProviderFixture(preseedRoot, {first: firstFixtureResponse, queued: queuedFixtureResponse});
  try {
    const result = await verifyInstalledDesktop(setup, unpacked, {
      installedBuildBinding: binding,
      integrationDisclosure: {
        scope: 'The M15 integration uses a disposable opencode-go account with a literal non-secret fixture key and sends inference API requests only to the verification-owned loopback TLS endpoint.',
        inference: 'owned-loopback-fixture-only',
        auth: 'literal-nonsecret-fixture-key-only',
      },
      scenarioEnvironment: {
        NODE_EXTRA_CA_CERTS: fixture.caPath,
        HARNESS_FLAG_UI_SOURCE_WORKBENCH_V1: 'true',
      },
      prepareScenario: async directory => {
        seed = await seedInstalledWorkbenchProfile(directory);
        return {
          kind: 'm15-provider-dispatch-seed', profile: seed.profile.path, accountId: seed.accountId,
          provider: 'opencode-go', modelId: 'opencode-go/minimax-m3.1-flash-free',
          auth: 'literal verification-only plan key in the disposable profile; no real provider credential',
        };
      },
      onVerifiedInstalledPage: async context => {
        if (!seed) throw Error('M15 provider seed missing.');
        if (context.provenance.sourceSha !== productSourceSha || context.provenance.installerSha256 !== installerSha256 || context.provenance.payloadSha256 !== expected.sha256) throw Error('M15 callback provenance mismatch.');
        await verifyInstalledWorkbenchUI(context.page, seed, context.iteration, observations, opencodeWorkbenchProvider(fixture));
        return {
          kind: 'm15-provider-dispatch', status: 'PASS', iteration: context.iteration,
          sourceSha: productSourceSha, harnessSourceSha, buildReference: context.buildReference,
          binding: {provider: 'opencode-go', modelId: 'opencode-go/minimax-m3.1-flash-free', api: 'openai-completions', endpoint: 'https://opencode.ai/inference/go/openai/v1/chat/completions', credentialReference: 'verification-owned literal fixture key (non-secret; no upstream value)'},
          ownedFixture: fixture.receipt(),
          observations: observations.filter(entry => entry.iteration === context.iteration),
        };
      },
    });
    if (!seed) throw Error('M15 provider seed was not created.');
    const storage = await observeInstalledWorkbenchStorage(seed, 2, fixture.requests.length);
    const evidence = {
      version: 1,
      createdAt: new Date().toISOString(),
      passed: result.receipt.passed === true && fixture.requests.length === 2,
      scope: 'M15 issue #1033 provider dispatch from the installed packaged product: queued AFTER_CURRENT source-aware input dispatches exactly once after the active run settles; request content is source-bound; result and custody survive restart; unrelated task remains untouched.',
      sourceSha: productSourceSha,
      harnessSourceSha,
      installerSha256,
      payloadSha256: expected.sha256,
      binding: {provider: 'opencode-go', modelId: 'opencode-go/minimax-m3.1-flash-free', api: 'openai-completions', endpoint: 'https://opencode.ai/inference/go/openai/v1/chat/completions', credentialReference: 'verification-owned literal fixture key (non-secret; no upstream value)'},
      ownedFixture: fixture.receipt(),
      providerNetworkCalls: fixture.requests.length,
      providerRequests: fixture.requests.map(request => ({...request, body: JSON.parse(request.body)})),
      observations,
      storage,
      installedVerificationDirectory: result.directory,
      flags: {uiSourceWorkbenchV1ProductionDefault: false, activatedOnlyForDisposableInstalledProfile: true, reviewerApproval: false},
      limitations: ['This is an owned loopback provider endpoint, not commercial hosted-provider inference. It measures the real packaged provider runtime network dispatch path and exact OpenAI-compatible request bytes without using external credentials.'],
    };
    await writeFile(join(result.directory, 'm15-provider-dispatch-evidence.json'), JSON.stringify(evidence, null, 2));
    return {evidence, verification: result};
  } finally {
    await fixture.close();
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [setup, unpacked] = process.argv.slice(2);
  if (!setup || !unpacked) throw Error('Usage: tsx scripts/verify-m15-provider-dispatch.ts <Setup.exe> <win-unpacked>');
  const result = await runM15ProviderDispatchVerification({setup, unpacked});
  console.log(JSON.stringify({passed: result.evidence.passed, providerNetworkCalls: result.evidence.providerNetworkCalls, directory: result.evidence.installedVerificationDirectory}));
  if (!result.evidence.passed) process.exitCode = 1;
}
