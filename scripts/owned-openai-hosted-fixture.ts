import {lookup as systemLookup} from 'node:dns';
import {resolve4} from 'node:dns/promises';
import type {LookupFunction} from 'node:net';
import {writeFile} from 'node:fs/promises';
import {createServer, request as upstreamRequest, type Server} from 'node:https';
import {join, resolve} from 'node:path';
import {listenOwnedProviderServer,ownedProviderFixtureClose,ownedProviderHostsContent,prepareOwnedProviderFixture,type OwnedProviderFixtureBase,type OwnedProviderRequest} from './owned-provider-fixture-shared.ts';

const host = 'api.openai.com';
export interface HostedOpenAIProviderRequest extends OwnedProviderRequest {
  responseStatus?: number;
  responseBodyBytes?: number;
  responseTerminal?: true;
  upstreamError?: string;
}
export interface HostedOpenAIProviderFixture extends OwnedProviderFixtureBase<HostedOpenAIProviderRequest> {}

/** Verification-owned TLS inspection forwarder for real hosted OpenAI inference.
 * The installed product still targets https://api.openai.com. For one disposable
 * verification run only, that name is loopback-mapped to this process, a local CA
 * terminates TLS, exact request metadata/body bytes are measured without recording
 * credential values, and every request is forwarded to the real api.openai.com
 * upstream using DNS addresses resolved before the hosts mapping is installed.
 * The first inference response stream is held only so the harness can queue
 * AFTER_CURRENT input while the first run is genuinely active; forwarded event
 * bytes are not altered. Terminal response events are then closed locally so
 * verification processes cannot be kept alive by idle keep-alive sockets. */
export async function startHostedOpenAIProviderFixture(directory: string): Promise<HostedOpenAIProviderFixture> {
  const fixtureDir = join(resolve(directory), 'owned-openai-hosted-fixture');
  const {hostsPath, originalHosts, caPath, caSha256, serverKey, serverCrt} = await prepareOwnedProviderFixture({fixtureDir, host, caCommonName: 'GenV1 OpenAI Hosted Verification CA'});
  const upstreamAddresses = [...new Set(await resolve4(host))];
  if (!upstreamAddresses.length) throw Error('Could not resolve the real api.openai.com upstream before measurement.');
  let upstreamIndex = 0;
  const pinnedLookup: LookupFunction = (hostname, options, callback) => {
    if (hostname !== host) return systemLookup(hostname, options, callback);
    const address = upstreamAddresses[upstreamIndex++ % upstreamAddresses.length];
    if (options.all) callback(null, [{address, family: 4}]);
    else callback(null, address, 4);
  };

  const requests: HostedOpenAIProviderRequest[] = [];
  let releaseFirst!: () => void;
  const firstRelease = new Promise<void>(accept => { releaseFirst = accept; });
  const server: Server = createServer({key: serverKey, cert: serverCrt}, (clientRequest, clientResponse) => {
    const chunks: Buffer[] = [];
    let bodyBytes = 0;
    clientRequest.on('data', chunk => {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      bodyBytes += buffer.length;
      if (bodyBytes <= 2 * 1024 * 1024) chunks.push(buffer);
      else clientRequest.destroy();
    });
    clientRequest.on('end', () => {
      const bodyBuffer = Buffer.concat(chunks);
      const record: HostedOpenAIProviderRequest = {
        index: requests.length + 1,
        method: clientRequest.method ?? '',
        url: clientRequest.url ?? '',
        bodyBytes,
        body: bodyBuffer.toString('utf8'),
        authorization: clientRequest.headers.authorization ? 'present' : 'missing',
        sessionHeader: null,
        receivedAt: new Date().toISOString(),
      };
      requests.push(record);
      const inferenceOrdinal = record.method === 'POST' && record.url.startsWith('/v1/responses') ? requests.filter(entry => entry.method === 'POST' && entry.url.startsWith('/v1/responses')).length : 0;
      void writeFile(join(fixtureDir, 'provider-requests.json'), JSON.stringify(requests.map(({body: _body, ...safe}) => safe), null, 2)).catch(() => {});
      const headers: Record<string, string | string[] | undefined> = {...clientRequest.headers, host};
      delete headers.connection;
      delete headers['proxy-connection'];
      const upstream = upstreamRequest({
        hostname: host,
        port: 443,
        method: record.method,
        path: record.url,
        headers,
        lookup: pinnedLookup,
        servername: host,
        rejectUnauthorized: true,
      }, upstreamResponse => {
        record.responseStatus = upstreamResponse.statusCode;
        let responseBodyBytes = 0;
        let sseText = '';
        let clientFinished = false;
        const finishClient = () => {
          if (clientFinished) return;
          clientFinished = true;
          record.responseTerminal = true;
          record.responseBodyBytes = responseBodyBytes;
          if (!clientResponse.writableEnded) clientResponse.end();
          upstreamResponse.destroy();
        };
        const forward = () => {
          upstreamResponse.on('data', chunk => {
            const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            responseBodyBytes += buffer.length;
            record.responseBodyBytes = responseBodyBytes;
            let terminalEventComplete = false;
            if (inferenceOrdinal > 0 && sseText.length < 4 * 1024 * 1024) {
              sseText = (sseText + buffer.toString('utf8')).slice(-4 * 1024 * 1024);
              const terminal = /event:\s*response\.(?:completed|incomplete|failed|cancelled)/.exec(sseText);
              if (terminal && /\r?\n\r?\n/.test(sseText.slice(terminal.index))) terminalEventComplete = true;
            }
            clientResponse.write(buffer, () => { if (terminalEventComplete) finishClient(); });
          });
          upstreamResponse.on('end', finishClient);
          upstreamResponse.on('error', finishClient);
        };
        clientResponse.shouldKeepAlive = false;
        clientResponse.writeHead(upstreamResponse.statusCode ?? 502, {...upstreamResponse.headers, connection: 'close'});
        if (inferenceOrdinal === 1) void firstRelease.then(forward);
        else forward();
      });
      upstream.on('error', error => {
        record.upstreamError = error.message.slice(0, 500);
        if (!clientResponse.headersSent) clientResponse.writeHead(502, {'content-type': 'application/json'});
        clientResponse.end(JSON.stringify({error: {message: 'verification forwarder upstream error'}}));
      });
      upstream.write(bodyBuffer);
      upstream.end();
    });
  });
  await listenOwnedProviderServer(server);
  await writeFile(hostsPath, ownedProviderHostsContent(originalHosts, host, 'Gen-V1 M15 hosted OpenAI verification forwarder'), 'utf8');

  return {
    caPath,
    hostsPath,
    hostsMapped: true,
    requests,
    releaseFirst,
    close: ownedProviderFixtureClose(server, hostsPath, originalHosts, releaseFirst),
    receipt: () => ({
      kind: 'owned-openai-hosted-tls-inspection-forwarder',
      endpoint: 'https://' + host,
      mappedTo: '127.0.0.1:443',
      upstream: 'real api.openai.com HTTPS service',
      upstreamAddresses,
      hostsPath,
      caSha256,
      certificate: 'locally generated verification-owned CA and api.openai.com leaf; trusted only through NODE_EXTRA_CA_CERTS for the disposable installed run',
      commercialProviderInference: true,
      credentialHandling: 'real ChatGPT OAuth access token passed through the owned local forwarder in memory; authorization values were never recorded, printed or committed',
      requestCount: requests.length,
      inferenceRequestCount: requests.filter(entry => entry.method === 'POST' && entry.url.startsWith('/v1/responses')).length,
    }),
  };
}
