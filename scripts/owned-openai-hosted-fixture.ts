import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {lookup as systemLookup} from 'node:dns';
import {resolve4} from 'node:dns/promises';
import type {LookupFunction} from 'node:net';
import {readFile, writeFile, mkdir} from 'node:fs/promises';
import {createServer, request as upstreamRequest, type Server} from 'node:https';
import {join, resolve} from 'node:path';
import {promisify} from 'node:util';

const execFileAsync = promisify(execFile);
const host = 'api.openai.com';
export interface HostedOpenAIProviderRequest {
  index: number;
  method: string;
  url: string;
  bodyBytes: number;
  body: string;
  authorization: 'present' | 'missing';
  sessionHeader: string | null;
  receivedAt: string;
  responseStatus?: number;
  responseBodyBytes?: number;
  upstreamError?: string;
}
export interface HostedOpenAIProviderFixture {
  caPath: string;
  hostsPath: string;
  hostsMapped: true;
  requests: HostedOpenAIProviderRequest[];
  releaseFirst: () => void;
  close: () => Promise<void>;
  receipt: () => Record<string, unknown>;
}

const openssl = (args: string[], cwd: string) => execFileAsync('openssl', args, {cwd, windowsHide: true});

/** Verification-owned TLS inspection forwarder for real hosted OpenAI inference.
 * The installed product still targets https://api.openai.com. For one disposable
 * verification run only, that name is loopback-mapped to this process, a local CA
 * terminates TLS, exact request metadata/body bytes are measured without recording
 * credential values, and every request is forwarded to the real api.openai.com
 * upstream using DNS addresses resolved before the hosts mapping is installed. */
export async function startHostedOpenAIProviderFixture(directory: string): Promise<HostedOpenAIProviderFixture> {
  const fixtureDir = join(resolve(directory), 'owned-openai-hosted-fixture');
  await mkdir(fixtureDir, {recursive: true});
  const caCnf = join(fixtureDir, 'ca.cnf'), serverCnf = join(fixtureDir, 'server.cnf');
  const caKey = join(fixtureDir, 'ca.key'), caCrt = join(fixtureDir, 'ca.crt');
  const serverKey = join(fixtureDir, 'server.key'), serverCsr = join(fixtureDir, 'server.csr'), serverCrt = join(fixtureDir, 'server.crt');
  await writeFile(caCnf, '[req]\ndistinguished_name=dn\nx509_extensions=v3ca\nprompt=no\n[dn]\nCN=GenV1 OpenAI Hosted Verification CA\n[v3ca]\nsubjectKeyIdentifier=hash\nauthorityKeyIdentifier=keyid:always,issuer\nbasicConstraints=critical,CA:true\nkeyUsage=critical,keyCertSign,cRLSign\n');
  await writeFile(serverCnf, `[req]\ndistinguished_name=dn\nx509_extensions=v3\nprompt=no\n[dn]\nCN=${host}\n[v3]\nsubjectAltName=DNS:${host}\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\nbasicConstraints=critical,CA:false\n`);
  await openssl(['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', caKey, '-out', caCrt, '-days', '2', '-config', caCnf], fixtureDir);
  await openssl(['req', '-newkey', 'rsa:2048', '-nodes', '-keyout', serverKey, '-out', serverCsr, '-config', serverCnf], fixtureDir);
  await openssl(['x509', '-req', '-in', serverCsr, '-CA', caCrt, '-CAkey', caKey, '-CAcreateserial', '-out', serverCrt, '-days', '2', '-extensions', 'v3', '-extfile', serverCnf], fixtureDir);

  const upstreamAddresses = [...new Set(await resolve4(host))];
  if (!upstreamAddresses.length) throw Error('Could not resolve the real api.openai.com upstream before measurement.');
  let upstreamIndex = 0;
  const pinnedLookup: LookupFunction = (hostname, options, callback) => {
    if (hostname !== host) return systemLookup(hostname, options, callback);
    const address = upstreamAddresses[upstreamIndex++ % upstreamAddresses.length];
    if (options.all) callback(null, [{address, family: 4}]);
    else callback(null, address, 4);
  };

  const hostsPath = process.env.SystemRoot ? join(process.env.SystemRoot, 'System32', 'drivers', 'etc', 'hosts') : 'C:\\Windows\\System32\\drivers\\etc\\hosts';
  const originalHosts = await readFile(hostsPath, 'utf8');
  if (new RegExp('^\\s*127\\.0\\.0\\.1\\s+' + host.replace(/\./g, '\\.') + '(\\s|$)', 'm').test(originalHosts)) throw Error(host + ' is already loopback-mapped; refusing ambiguous provider measurement.');

  const caSha256 = createHash('sha256').update(await readFile(caCrt)).digest('hex');
  const requests: HostedOpenAIProviderRequest[] = [];
  const server: Server = createServer({key: await readFile(serverKey), cert: await readFile(serverCrt)}, (clientRequest, clientResponse) => {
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
        upstreamResponse.on('data', chunk => { responseBodyBytes += chunk.length; });
        upstreamResponse.on('end', () => { record.responseBodyBytes = responseBodyBytes; });
        clientResponse.writeHead(upstreamResponse.statusCode ?? 502, upstreamResponse.headers);
        upstreamResponse.pipe(clientResponse);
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
  await new Promise<void>((accept, reject) => {
    server.once('error', reject);
    server.listen(443, '127.0.0.1', () => { server.off('error', reject); accept(); });
  });
  await writeFile(hostsPath, originalHosts.replace(/\s*$/, '') + '\n# Gen-V1 M15 hosted OpenAI verification forwarder\n127.0.0.1 ' + host + '\n', 'utf8');

  let closed = false;
  return {
    caPath: caCrt,
    hostsPath,
    hostsMapped: true,
    requests,
    releaseFirst: () => {},
    close: async () => {
      if (closed) return;
      closed = true;
      try { await writeFile(hostsPath, originalHosts, 'utf8'); }
      finally {
        server.closeAllConnections();
        await new Promise<void>(accept => server.close(() => accept()));
      }
    },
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
