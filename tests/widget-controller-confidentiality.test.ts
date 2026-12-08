import { afterEach, describe, expect, it, vi } from 'vitest';
import { createWidgetRuntime } from '../packages/widgets/controller.ts';

describe('widget controller worker confidentiality', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('strips mount credentials before forwarding queued host messages to the worker', () => {
    let receive: (event: MessageEvent) => void = () => undefined;
    vi.stubGlobal('window', {
      addEventListener: (_type: string, listener: (event: MessageEvent) => void) => { receive = listener; },
      removeEventListener: vi.fn(),
    });
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => undefined)));

    type PostedFrame = { type: string; payload?: { type?: string; [key: string]: unknown }; [key: string]: unknown };
    const frames: PostedFrame[] = [];
    const contentWindow = { postMessage: (message: PostedFrame) => frames.push(message) };
    const iframe = { contentWindow } as unknown as HTMLIFrameElement;
    const identity = { token: 'secret-edit-token', mountId: 'mount-1', artifactId: 'artifact-1' };
    const runtime = createWidgetRuntime({
      iframe,
      identity,
      html: '<script>throw new Error("not executed")</script>',
      stateSchemaVersion: 3,
      onBridge: vi.fn(),
      onFailure: vi.fn(),
    });

    const inputs = { prompt: 'hello' }, state = { count: 1 }, theme = { accent: 'red' };
    runtime.post({
      channel: 'harness-widget',
      ...identity,
      type: 'init',
      inputs,
      state,
      theme,
      stateRevision: 7,
      unexpected: 'not-forwarded',
    });
    expect(frames).toHaveLength(1);
    expect(frames[0]).toMatchObject({ type: 'init', token: identity.token, mountId: identity.mountId, artifactId: identity.artifactId });

    receive({
      source: contentWindow,
      data: { channel: 'harness-widget', ...identity, type: 'worker.message', payload: { type: 'ready' } },
    } as unknown as MessageEvent);

    const workerFrames = frames.filter(message => message.type === 'worker.post');
    const initFrame = workerFrames.find(message => message.payload?.type === 'init');
    expect(initFrame).toMatchObject({ channel: 'harness-widget', ...identity });
    expect(initFrame?.payload).toEqual({ type: 'init', inputs, state, theme, stateRevision: 7 });
    expect(initFrame?.payload).not.toHaveProperty('token');
    expect(initFrame?.payload).not.toHaveProperty('mountId');
    expect(initFrame?.payload).not.toHaveProperty('artifactId');
    expect(initFrame?.payload).not.toHaveProperty('channel');
    expect(initFrame?.payload).not.toHaveProperty('unexpected');

    runtime.post({ channel: 'harness-widget', ...identity, type: 'checkpoint.ack', payload: { revision: 2 }, unexpected: 'not-forwarded' });
    const acknowledgement = frames.at(-1);
    expect(acknowledgement?.type).toBe('worker.post');
    expect(acknowledgement?.payload).toEqual({ type: 'checkpoint.ack', payload: { revision: 2 } });
    runtime.dispose();
  });
});
