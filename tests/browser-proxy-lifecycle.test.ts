import { describe, expect, it } from 'vitest';
import { once } from 'node:events';
import type { ClientRequest } from 'node:http';
import { connect as netConnect, Socket } from 'node:net';
import { PassThrough } from 'node:stream';
import { createBrowserProxy } from '../apps/desktop/browser-proxy.ts';

const publicDns = async () => [{ address: '93.184.216.34', family: 4 }];
const tick = () => new Promise(resolve => setTimeout(resolve, 0));
async function until(condition: () => boolean) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (condition()) return;
    await tick();
  }
  throw new Error('Timed out waiting for proxy activity');
}

describe('browser proxy lifecycle', () => {
  it('close destroys a stalled CONNECT upstream and settles repeatedly', async () => {
    const upstreams: Socket[] = [];
    const proxy = await createBrowserProxy({
      resolve: publicDns,
      connect: () => {
        const upstream = new Socket();
        upstreams.push(upstream);
        return upstream;
      },
    });
    const client = netConnect({ host: '127.0.0.1', port: proxy.port });
    await once(client, 'connect');
    const clientClosed = once(client, 'close');
    client.write('CONNECT example.com:443 HTTP/1.1\r\nHost: example.com:443\r\n\r\n');
    await until(() => upstreams.length === 1);

    const firstClose = proxy.close();
    const secondClose = proxy.close();
    expect(secondClose).toBe(firstClose);
    await firstClose;
    expect(upstreams[0].destroyed).toBe(true);
    await clientClosed;
  });

  it('destroys an ordinary HTTP upstream socket that appears after close starts', async () => {
    const upstreamSocket = new Socket();
    let requests = 0, emitSocket: () => void = () => undefined;
    const proxy = await createBrowserProxy({
      resolve: publicDns,
      request: () => {
        requests++;
        const upstream = new PassThrough();
        emitSocket = () => upstream.emit('socket', upstreamSocket);
        return upstream as unknown as ClientRequest;
      },
    });
    const client = netConnect({ host: '127.0.0.1', port: proxy.port });
    await once(client, 'connect');
    const clientClosed = once(client, 'close');
    client.write('GET http://example.com/ HTTP/1.1\r\nHost: example.com\r\nConnection: close\r\n\r\n');
    await until(() => requests === 1);

    const closing = proxy.close();
    emitSocket();
    await closing;
    expect(upstreamSocket.destroyed).toBe(true);
    await clientClosed;
  });
});
