import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFile, writeFile, mkdir} from 'node:fs/promises';
import type {Server} from 'node:https';
import {join} from 'node:path';
import {promisify} from 'node:util';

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
export interface OwnedProviderFixtureBase<Request> {
  caPath: string;
  hostsPath: string;
  hostsMapped: true;
  requests: Request[];
  releaseFirst: () => void;
  close: () => Promise<void>;
  receipt: () => Record<string, unknown>;
}

const execFileAsync = promisify(execFile);
const openssl = (args: string[], cwd: string) => execFileAsync('openssl', args, {cwd, windowsHide: true});
const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export async function prepareOwnedProviderFixture(options: {fixtureDir: string; host: string; caCommonName: string}) {
  const {fixtureDir, host, caCommonName} = options;
  await mkdir(fixtureDir, {recursive: true});
  const caCnf = join(fixtureDir, 'ca.cnf'), serverCnf = join(fixtureDir, 'server.cnf');
  const caKey = join(fixtureDir, 'ca.key'), caCrt = join(fixtureDir, 'ca.crt');
  const serverKey = join(fixtureDir, 'server.key'), serverCsr = join(fixtureDir, 'server.csr'), serverCrt = join(fixtureDir, 'server.crt');
  await writeFile(caCnf, `[req]\ndistinguished_name=dn\nx509_extensions=v3ca\nprompt=no\n[dn]\nCN=${caCommonName}\n[v3ca]\nsubjectKeyIdentifier=hash\nauthorityKeyIdentifier=keyid:always,issuer\nbasicConstraints=critical,CA:true\nkeyUsage=critical,keyCertSign,cRLSign\n`);
  await writeFile(serverCnf, `[req]\ndistinguished_name=dn\nx509_extensions=v3\nprompt=no\n[dn]\nCN=${host}\n[v3]\nsubjectAltName=DNS:${host}\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\nbasicConstraints=critical,CA:false\n`);
  await openssl(['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', caKey, '-out', caCrt, '-days', '2', '-config', caCnf], fixtureDir);
  await openssl(['req', '-newkey', 'rsa:2048', '-nodes', '-keyout', serverKey, '-out', serverCsr, '-config', serverCnf], fixtureDir);
  await openssl(['x509', '-req', '-in', serverCsr, '-CA', caCrt, '-CAkey', caKey, '-CAcreateserial', '-out', serverCrt, '-days', '2', '-extensions', 'v3', '-extfile', serverCnf], fixtureDir);

  const hostsPath = process.env.SystemRoot ? join(process.env.SystemRoot, 'System32', 'drivers', 'etc', 'hosts') : 'C:\\Windows\\System32\\drivers\\etc\\hosts';
  const originalHosts = await readFile(hostsPath, 'utf8');
  if (new RegExp('^\\s*127\\.0\\.0\\.1\\s+' + escapeRegExp(host) + '(\\s|$)', 'm').test(originalHosts)) throw Error(host + ' is already loopback-mapped; refusing ambiguous provider measurement.');
  return {
    hostsPath,
    originalHosts,
    caPath: caCrt,
    caSha256: createHash('sha256').update(await readFile(caCrt)).digest('hex'),
    serverKey: await readFile(serverKey),
    serverCrt: await readFile(serverCrt),
  };
}

export function ownedProviderHostsContent(originalHosts: string, host: string, comment: string) {
  return originalHosts.replace(/\s*$/, '') + '\n# ' + comment + '\n127.0.0.1 ' + host + '\n';
}

export async function listenOwnedProviderServer(server: Server) {
  await new Promise<void>((accept, reject) => {
    server.once('error', reject);
    server.listen(443, '127.0.0.1', () => { server.off('error', reject); accept(); });
  });
}

export function ownedProviderFixtureClose(server: Server, hostsPath: string, originalHosts: string, releaseFirst: () => void) {
  let closed = false;
  return async () => {
    if (closed) return;
    closed = true;
    releaseFirst();
    try { await writeFile(hostsPath, originalHosts, 'utf8'); }
    finally {
      server.closeAllConnections();
      await new Promise<void>(accept => server.close(() => accept()));
    }
  };
}
