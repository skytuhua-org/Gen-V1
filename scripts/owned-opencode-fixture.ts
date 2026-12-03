import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFile, writeFile, mkdir} from 'node:fs/promises';
import {createServer, type Server} from 'node:https';
import {join} from 'node:path';
import {promisify} from 'node:util';

const execFileAsync = promisify(execFile);
export interface OwnedProviderRequest {
  index: number;
  method: string;
  url: string;
  bodyBytes: number;
  body: string;
  authorization: 'present' | 'missing';
  sessionHeader: string | null;
  receivedAt: string;
}
export interface OwnedProviderFixture {
  caPath: string;
  hostsPath: string;
  hostsMapped: true;
  requests: OwnedProviderRequest[];
  releaseFirst: () => void;
  close: () => Promise<void>;
  receipt: () => Record<string, unknown>;
}

const openssl = (args: string[], cwd: string) => execFileAsync('openssl', args, {cwd, windowsHide: true});

/** Verification-owned loopback endpoint for the opencode-go plan-key runtime.
 * This deliberately does not use or imitate a commercial credential: the literal
 * fixture key is never valid upstream, opencode.ai is temporarily loopback-mapped,
 * and every measured request is owned by this process. The hosts file is restored
 * by close() and the exact redirection is disclosed in the receipt. */
export async function startOwnedProviderFixture(directory: string, responses: {first: string; queued: string}): Promise<OwnedProviderFixture> {
  const fixtureDir = join(directory, 'owned-provider-fixture');
  await mkdir(fixtureDir, {recursive: true});
  const caCnf = join(fixtureDir, 'ca.cnf'), serverCnf = join(fixtureDir, 'server.cnf');
  const caKey = join(fixtureDir, 'ca.key'), caCrt = join(fixtureDir, 'ca.crt');
  const serverKey = join(fixtureDir, 'server.key'), serverCsr = join(fixtureDir, 'server.csr'), serverCrt = join(fixtureDir, 'server.crt');
  await writeFile(caCnf, '[req]\ndistinguished_name=dn\nx509_extensions=v3ca\nprompt=no\n[dn]\nCN=GenV1 Owned Verification CA\n[v3ca]\nsubjectKeyIdentifier=hash\nauthorityKeyIdentifier=keyid:always,issuer\nbasicConstraints=critical,CA:true\nkeyUsage=critical,keyCertSign,cRLSign\n');
  await writeFile(serverCnf, '[req]\ndistinguished_name=dn\nx509_extensions=v3\nprompt=no\n[dn]\nCN=opencode.ai\n[v3]\nsubjectAltName=DNS:opencode.ai\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\nbasicConstraints=critical,CA:false\n');
  await openssl(['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', caKey, '-out', caCrt, '-days', '2', '-config', caCnf], fixtureDir);
  await openssl(['req', '-newkey', 'rsa:2048', '-nodes', '-keyout', serverKey, '-out', serverCsr, '-config', serverCnf], fixtureDir);
  await openssl(['x509', '-req', '-in', serverCsr, '-CA', caCrt, '-CAkey', caKey, '-CAcreateserial', '-out', serverCrt, '-days', '2', '-extensions', 'v3', '-extfile', serverCnf], fixtureDir);

  const hostsPath = process.env.SystemRoot ? join(process.env.SystemRoot, 'System32', 'drivers', 'etc', 'hosts') : 'C:\\Windows\\System32\\drivers\\etc\\hosts';
  const originalHosts = await readFile(hostsPath, 'utf8');
  if (/^\s*127\.0\.0\.1\s+opencode\.ai(\s|$)/m.test(originalHosts)) throw Error('opencode.ai is already loopback-mapped; refusing ambiguous provider measurement.');

  let releaseFirst!: () => void;
  const firstRelease = new Promise<void>(accept => { releaseFirst = accept; });
  const caSha256 = createHash('sha256').update(await readFile(caCrt)).digest('hex');
  const requests: OwnedProviderRequest[] = [];
  const endpointPath = '/inference/go/openai/v1/chat/completions';
  const server: Server = createServer({key: await readFile(serverKey), cert: await readFile(serverCrt)}, (request, response) => {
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
  await new Promise<void>((accept, reject) => {
    server.once('error', reject);
    server.listen(443, '127.0.0.1', () => { server.off('error', reject); accept(); });
  });
  await writeFile(hostsPath, originalHosts.replace(/\s*$/, '') + '\n# Gen-V1 M15 owned provider fixture\n127.0.0.1 opencode.ai\n', 'utf8');

  let closed = false;
  return {
    caPath: caCrt,
    hostsPath,
    hostsMapped: true,
    requests,
    releaseFirst,
    close: async () => {
      if (closed) return;
      closed = true;
      releaseFirst();
      try { await writeFile(hostsPath, originalHosts, 'utf8'); }
      finally {
        server.closeAllConnections();
        await new Promise<void>(accept => server.close(() => accept()));
      }
    },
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
