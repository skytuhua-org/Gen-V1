import {writeFile} from 'node:fs/promises';
import {createServer, type Server} from 'node:https';
import {join} from 'node:path';
import {listenOwnedProviderServer,ownedProviderFixtureClose,ownedProviderHostsContent,prepareOwnedProviderFixture,type OwnedProviderFixtureBase,type OwnedProviderRequest} from './owned-provider-fixture-shared.ts';
export type {OwnedProviderRequest};
export interface OwnedProviderFixture extends OwnedProviderFixtureBase<OwnedProviderRequest> {}

/** Verification-owned loopback endpoint for the opencode-go plan-key runtime.
 * This deliberately does not use or imitate a commercial credential: the literal
 * fixture key is never valid upstream, opencode.ai is temporarily loopback-mapped,
 * and every measured request is owned by this process. The hosts file is restored
 * by close() and the exact redirection is disclosed in the receipt. */
export async function startOwnedProviderFixture(directory: string, responses: {first: string; queued: string}): Promise<OwnedProviderFixture> {
  const fixtureDir = join(directory, 'owned-provider-fixture');
  const {hostsPath, originalHosts, caPath, caSha256, serverKey, serverCrt} = await prepareOwnedProviderFixture({fixtureDir, host: 'opencode.ai', caCommonName: 'GenV1 Owned Verification CA'});
  let releaseFirst!: () => void;
  const firstRelease = new Promise<void>(accept => { releaseFirst = accept; });
  const requests: OwnedProviderRequest[] = [];
  const endpointPath = '/inference/go/openai/v1/chat/completions';
  const server: Server = createServer({key: serverKey, cert: serverCrt}, (request, response) => {
    let body = '';
    request.on('data', chunk => { body += chunk; if (body.length > 2 * 1024 * 1024) request.destroy(); });
    request.on('end', () => void (async () => {
      const index = requests.length + 1;
      requests.push({
        index, method: request.method ?? '', url: request.url ?? '', bodyBytes: Buffer.byteLength(body), body,
        authorization: request.headers.authorization ? 'present' : 'missing',
        sessionHeader: typeof request.headers['x-opencode-session'] === 'string' ? request.headers['x-opencode-session'] : null,
        receivedAt: new Date().toISOString(),
      });
      await writeFile(join(fixtureDir, 'provider-requests.json'), JSON.stringify(requests, null, 2));
      if (request.method !== 'POST' || request.url !== endpointPath) {
        response.writeHead(404, {'content-type': 'application/json'});
        response.end(JSON.stringify({error: {message: 'not found'}}));
        return;
      }
      const payload = JSON.parse(body || '{}');
      const text = index === 1 ? responses.first : responses.queued;
      const chunk = (delta: Record<string, string>, finish: string | null = null, usage?: Record<string, number>) =>
        `data: ${JSON.stringify({id: 'chatcmpl-owned-fixture-' + index, object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000), model: payload.model, choices: [{index: 0, delta, finish_reason: finish}], ...(usage ? {usage} : {})})}\n\n`;
      response.shouldKeepAlive = false;
      response.writeHead(200, {'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'close'});
      if (index === 1) await firstRelease;
      response.write(chunk({role: 'assistant', content: text}));
      response.write(chunk({}, 'stop', {prompt_tokens: 20, completion_tokens: 10, total_tokens: 30}));
      response.end('data: [DONE]\n\n');
    })().catch(() => request.destroy()));
  });
  await listenOwnedProviderServer(server);
  await writeFile(hostsPath, ownedProviderHostsContent(originalHosts, 'opencode.ai', 'Gen-V1 M15 owned provider fixture'), 'utf8');

  return {
    caPath,
    hostsPath,
    hostsMapped: true,
    requests,
    releaseFirst,
    close: ownedProviderFixtureClose(server, hostsPath, originalHosts, releaseFirst),
    receipt: () => ({
      kind: 'owned-opencode-go-plan-key-fixture',
      endpoint: 'https://opencode.ai' + endpointPath,
      mappedTo: '127.0.0.1:443',
      hostsPath,
      caSha256,
      certificate: 'locally generated verification-owned CA and opencode.ai leaf; not installed in a persistent trust store',
      commercialProviderInference: false,
      externalProviderDependency: 'none: opencode-go plan-key registration accepts the literal verification key without upstream validation; all measured inference traffic is loopback-owned',
      requestCount: requests.length,
    }),
  };
}
