import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {readFile, realpath, rm, writeFile} from 'node:fs/promises';
import {isAbsolute, join, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {packageContentManifest, verifyInstalledDesktop, type InstalledVerifierBuildBinding} from './verify-installed-desktop.ts';
import {seedInstalledWorkbenchProfile, verifyInstalledWorkbenchUI, observeInstalledWorkbenchStorage, hostedOpenAIWorkbenchProvider, HOSTED_OPENAI_WORKBENCH_SCENARIO, type InstalledWorkbenchObservation, type InstalledWorkbenchSeed} from './installed-workbench-provider-dispatch.ts';
import {startHostedOpenAIProviderFixture} from './owned-openai-hosted-fixture.ts';
import {subscriptionModels} from '../packages/runtime-pi/models.ts';

async function hashFile(path: string) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}
const parseBody = (body: string) => {
  try { return JSON.parse(body); }
  catch { return {unparsedUtf8Bytes: Buffer.byteLength(body)}; }
};

export async function runM15OpenAIHostedDispatchVerification(input: {setup: string; unpacked: string; auth: string}) {
  if (process.platform !== 'win32' || process.arch !== 'x64') throw Error('M15 hosted OpenAI dispatch verification requires Windows x64.');
  if (!isAbsolute(input.setup) || !isAbsolute(input.unpacked) || !isAbsolute(input.auth)) throw Error('Pass absolute installer, unpacked-directory and OAuth auth.json paths.');
  const setup = await realpath(input.setup), unpacked = await realpath(input.unpacked), auth = await realpath(input.auth);
  const harnessSourceSha = execFileSync('git', ['rev-parse', 'HEAD'], {cwd: process.cwd(), encoding: 'utf8'}).trim();
  const productSourceSha = process.env.M15_PRODUCT_SOURCE_SHA ?? harnessSourceSha;
  if (!/^[0-9a-f]{40}$/.test(harnessSourceSha) || !/^[0-9a-f]{40}$/.test(productSourceSha)) throw Error('Could not bind verification to the checked-out source SHA.');
  const scenario = {...HOSTED_OPENAI_WORKBENCH_SCENARIO, authCopyPath: auth};
  const availableModels = await subscriptionModels(auth, 'openai');
  const selectedModel = availableModels.find(model => model.id === scenario.modelId);
  if (!selectedModel) throw Error('The selected hosted OpenAI model is unavailable for this OAuth account: ' + scenario.modelId);
  if (!selectedModel.thinkingLevels?.includes('low')) throw Error('The selected hosted OpenAI model does not advertise low reasoning for this OAuth account.');

  const installerSha256 = await hashFile(setup), expected = await packageContentManifest(unpacked);
  const binding: InstalledVerifierBuildBinding = {
    reference: 'local-owned-m15-openai-hosted-verification:' + productSourceSha + ':' + installerSha256.slice(0, 16),
    sourceSha: productSourceSha, installerSha256, payloadSha256: expected.sha256,
  };

  let seed: InstalledWorkbenchSeed | undefined;
  const observations: InstalledWorkbenchObservation[] = [];
  const preseedRoot = resolve('.harness-m15-openai-hosted-fixture-' + Date.now());
  const fixture = await startHostedOpenAIProviderFixture(preseedRoot);
  const provider = hostedOpenAIWorkbenchProvider(fixture);
  try {
    const result = await verifyInstalledDesktop(setup, unpacked, {
      installedBuildBinding: binding,
      integrationDisclosure: {
        scope: 'The M15 integration uses a disposable openai account with a real ChatGPT OAuth credential copied into the disposable profile. Provider HTTPS requests are terminated by a verification-owned local TLS inspection endpoint and forwarded to the real api.openai.com service so exact request metadata and bodies can be measured without recording credential values.',
        inference: 'real-hosted-openai-through-owned-local-tls-inspection-forwarder',
        auth: 'real-chatgpt-oauth-credential-values-never-recorded',
      },
      scenarioEnvironment: {
        NODE_EXTRA_CA_CERTS: fixture.caPath,
        HARNESS_FLAG_UI_SOURCE_WORKBENCH_V1: 'true',
      },
      prepareScenario: async directory => {
        seed = await seedInstalledWorkbenchProfile(directory, scenario);
        return {
          kind: 'm15-openai-hosted-dispatch-seed', profile: seed.profile.path, accountId: seed.accountId,
          provider: scenario.providerId, modelId: scenario.modelId, thinkingLevel: scenario.thinkingLevel,
          auth: 'real ChatGPT OAuth credential copied into the disposable account profile; credential values are not disclosed',
        };
      },
      onVerifiedInstalledPage: async context => {
        if (!seed) throw Error('M15 hosted OpenAI seed missing.');
        if (context.provenance.sourceSha !== productSourceSha || context.provenance.installerSha256 !== installerSha256 || context.provenance.payloadSha256 !== expected.sha256) throw Error('M15 hosted OpenAI callback provenance mismatch.');
        await verifyInstalledWorkbenchUI(context.page, seed, context.iteration, observations, provider);
        return {
          kind: 'm15-openai-hosted-dispatch', status: 'PASS', iteration: context.iteration,
          sourceSha: productSourceSha, harnessSourceSha, buildReference: context.buildReference,
          binding: {provider: scenario.providerId, modelId: scenario.modelId, thinkingLevel: scenario.thinkingLevel, api: 'openai-responses', endpoint: 'https://api.openai.com/v1/responses', credentialReference: 'real ChatGPT OAuth credential; values not recorded'},
          ownedFixture: fixture.receipt(),
          observations: observations.filter(entry => entry.iteration === context.iteration),
        };
      },
    });
    if (!seed) throw Error('M15 hosted OpenAI seed was not created.');
    const inferenceRequests = provider.inferenceRequests();
    const firstDispatches = inferenceRequests.filter(request => provider.finalUserText(request.body).includes(scenario.firstText));
    const queuedDispatches = inferenceRequests.filter(request => provider.finalUserText(request.body).includes(scenario.queuedText));
    const storage = await observeInstalledWorkbenchStorage(seed, 2, inferenceRequests.length);
    const evidence = {
      version: 1,
      createdAt: new Date().toISOString(),
      passed: result.receipt.passed === true && firstDispatches.length >= 1 && queuedDispatches.length === 1 && inferenceRequests.every(request => 'responseStatus' in request && request.responseStatus === 200),
      scope: 'M15 issue #1033 provider dispatch from the installed packaged product using real hosted OpenAI inference: queued AFTER_CURRENT source-aware input dispatches exactly once after the active run settles; request content is source-bound; result and custody survive restart; unrelated task remains untouched.',
      sourceSha: productSourceSha,
      harnessSourceSha,
      installerSha256,
      payloadSha256: expected.sha256,
      binding: {provider: scenario.providerId, modelId: scenario.modelId, modelName: selectedModel.name, thinkingLevel: scenario.thinkingLevel, api: 'openai-responses', endpoint: 'https://api.openai.com/v1/responses', credentialReference: 'real ChatGPT OAuth credential; values not recorded'},
      modelCatalog: {checkedAt: new Date().toISOString(), selectedModelAvailable: true, selectedModelThinkingLevels: selectedModel.thinkingLevels ?? [], exactUserRequestedModel: 'openai/gpt-6.1-luna', exactUserRequestedModelAvailable: availableModels.some(model => model.id === 'openai/gpt-6.1-luna')},
      ownedFixture: fixture.receipt(),
      providerNetworkCalls: inferenceRequests.length,
      providerNetworkCallMeaning: 'Count of measured POST /v1/responses inference API calls, including any model tool-loop continuations or transport retries; initial user-dispatch identity is recorded separately.',
      interceptedProviderRequests: fixture.requests.length,
      providerRequests: fixture.requests.map(request => ({...request, body: parseBody(request.body)})),
      inferenceRequestIndexes: inferenceRequests.map(request => request.index),
      initialUserDispatchIndexes: {first: firstDispatches.map(request => request.index), queued: queuedDispatches.map(request => request.index)},
      observations,
      storage,
      installedVerificationDirectory: result.directory,
      flags: {uiSourceWorkbenchV1ProductionDefault: false, activatedOnlyForDisposableInstalledProfile: true, reviewerApproval: false},
      limitations: ['The product target remains https://api.openai.com and upstream inference is real hosted OpenAI, but TLS is terminated for measurement by a verification-owned local forwarder using a temporary hosts-file mapping and disposable local CA. This measures exact provider request bytes and real hosted responses; it is not an untouched direct network path.', 'The forwarder holds only the first inference response stream so AFTER_CURRENT input can be queued while that run is genuinely active, and closes response streams after terminal OpenAI events to prevent idle keep-alive verification hangs. Forwarded request/response event content is not altered.'],
    };
    const serializedEvidence = JSON.stringify(evidence, null, 2);
    const oauth = (JSON.parse(await readFile(auth, 'utf8')) as {openai?: {access?: unknown; refresh?: unknown}}).openai;
    for (const value of [oauth?.access, oauth?.refresh]) if (typeof value === 'string' && value.length > 12 && serializedEvidence.includes(value)) throw Error('Hosted OpenAI evidence contains credential material; publication is refused.');
    await writeFile(join(result.directory, 'm15-openai-hosted-dispatch-evidence.json'), serializedEvidence);
    return {evidence, verification: result};
  } finally {
    if (seed?.authPath) await rm(seed.authPath, {force: true}).catch(() => {});
    await fixture.close();
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [setup, unpacked, auth] = process.argv.slice(2);
  if (!setup || !unpacked || !auth) throw Error('Usage: tsx scripts/verify-m15-openai-hosted-dispatch.ts <Setup.exe> <win-unpacked> <oauth-auth.json>');
  const result = await runM15OpenAIHostedDispatchVerification({setup, unpacked, auth});
  console.log(JSON.stringify({passed: result.evidence.passed, providerNetworkCalls: result.evidence.providerNetworkCalls, directory: result.evidence.installedVerificationDirectory}));
  if (!result.evidence.passed) process.exitCode = 1;
}
