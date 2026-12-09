import io
path = 'tests/desktop-restart-quit.test.ts'
s = io.open(path, encoding='utf-8', newline='').read()

# hoisted mock handle for sign-in launches
old = """const desktop = vi.hoisted(() => ({
  shortcut: vi.fn(), appOn: vi.fn(), appExit: vi.fn(), handle: vi.fn(), loaded: vi.fn(),
  spawn: vi.fn(), events: vi.fn(), proxy: vi.fn(), attentionStop: vi.fn(),
}));"""
new = """const desktop = vi.hoisted(() => ({
  shortcut: vi.fn(), appOn: vi.fn(), appExit: vi.fn(), handle: vi.fn(), loaded: vi.fn(),
  spawn: vi.fn(), events: vi.fn(), proxy: vi.fn(), attentionStop: vi.fn(), signInLaunch: vi.fn(),
}));"""
assert old in s; s = s.replace(old, new, 1)

# mock auth-launcher, preserving the real target parser
old = """vi.mock('../apps/desktop/attention-popups.ts', () => ({
  createAttentionPopups: () => ({ start() {}, stop: desktop.attentionStop }),
}));"""
new = """vi.mock('../apps/desktop/attention-popups.ts', () => ({
  createAttentionPopups: () => ({ start() {}, stop: desktop.attentionStop }),
}));
vi.mock('../apps/desktop/auth-launcher.ts', async original => ({
  ...await original<typeof import('../apps/desktop/auth-launcher.ts')>(),
  launchDesktopSignIn: desktop.signInLaunch,
}));"""
assert old in s; s = s.replace(old, new, 1)

# readFile import for hold assertions
old = "import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';"
assert old in s  # already present

# append tests at end of file
tests = """
it('quits in one bounded pass when sign-in teardown stays unconfirmed and preserves a durable hold', async () => {
  const fixture = await launch();
  const completion = deferred();
  desktop.signInLaunch.mockResolvedValue({
    completion: completion.promise,
    cancel: async () => { throw Object.assign(Error('Native shutdown could not be confirmed.'), { code: 'RUNTIME_TEARDOWN_FAILED' }); },
  });
  const flow = await fixture.invoke(channels.signIn, 'openai') as { id: string; state: string };
  await eventually(async () => {
    expect(((await fixture.invoke(channels.activeSignIn)) as { state?: string } | null)?.state).toBe('waiting');
  });
  await expect(fixture.invoke(channels.cancelSignIn, flow.id)).rejects.toThrow();
  const blocked = await fixture.invoke(channels.activeSignIn) as { state: string };
  expect(blocked.state).toBe('blocked');

  await fixture.beginQuit();
  await finishQuit(fixture);

  const hold = JSON.parse(await readFile(join(directory!, 'signin-hold.json'), 'utf8')) as Record<string, unknown>;
  expect(hold).toMatchObject({ version: 1, flowId: flow.id, providerId: 'openai', state: 'blocked' });
  expect(typeof hold.recordedAt).toBe('string');
});

it('re-publishes a preserved sign-in hold after relaunch and recovers through explicit cancellation', async () => {
  const reused = await mkdtemp(join(tmpdir(), 'gen-signin-hold-'));
  const completion = deferred();
  desktop.signInLaunch.mockResolvedValue({
    completion: completion.promise,
    cancel: async () => { throw Object.assign(Error('Native shutdown could not be confirmed.'), { code: 'RUNTIME_TEARDOWN_FAILED' }); },
  });
  const first = await launch(undefined, reused);
  const flow = await first.invoke(channels.signIn, 'openai') as { id: string };
  await eventually(async () => {
    expect(((await first.invoke(channels.activeSignIn)) as { state?: string } | null)?.state).toBe('waiting');
  });
  await expect(first.invoke(channels.cancelSignIn, flow.id)).rejects.toThrow();
  await first.beginQuit();
  await finishQuit(first);

  vi.resetModules();
  vi.clearAllMocks();
  desktop.signInLaunch.mockResolvedValue({ completion: new Promise(() => {}), cancel: async () => {} });
  const recovered = await launch(undefined, reused);
  const held = await recovered.invoke(channels.activeSignIn) as { id: string; state: string } | null;
  expect(held).toMatchObject({ id: flow.id, state: 'blocked' });

  // The explicit user cancellation is the sanctioned recovery route after the
  // user verifies connection status; it confirms teardown and clears the guard.
  const cancelled = await recovered.invoke(channels.cancelSignIn, flow.id) as { state: string };
  expect(cancelled.state).toBe('cancelled');
  expect(await recovered.invoke(channels.activeSignIn)).toBeNull();
  await expect(readFile(join(reused, 'signin-hold.json'), 'utf8')).rejects.toThrow();

  const retry = await recovered.invoke(channels.signIn, 'openai') as { id: string; state: string };
  expect(retry.id).not.toBe(flow.id);
  await recovered.beginQuit();
  await finishQuit(recovered);
});

it('keeps an unattended recovered hold durable across repeated shutdowns', async () => {
  const reused = await mkdtemp(join(tmpdir(), 'gen-signin-hold-kept-'));
  await writeFile(join(reused, 'signin-hold.json'), JSON.stringify({
    version: 1, flowId: 'f'.repeat(32), providerId: 'openai', state: 'blocked', recordedAt: new Date().toISOString(),
  }), 'utf8');
  const fixture = await launch(undefined, reused);
  const held = await fixture.invoke(channels.activeSignIn) as { state: string } | null;
  expect(held?.state).toBe('blocked');
  // Application close must not silently retire the guard: the hold survives
  // because native teardown was never confirmed.
  await fixture.beginQuit();
  await finishQuit(fixture);
  const hold = JSON.parse(await readFile(join(reused, 'signin-hold.json'), 'utf8')) as Record<string, unknown>;
  expect(hold).toMatchObject({ flowId: 'f'.repeat(32), state: 'blocked' });
});

it('writes no hold after a normal sign-in completes before quit', async () => {
  const fixture = await launch();
  const completion = deferred();
  desktop.signInLaunch.mockResolvedValue({ completion: completion.promise, cancel: async () => {} });
  const flow = await fixture.invoke(channels.signIn, 'openai') as { id: string };
  await eventually(async () => {
    expect(((await fixture.invoke(channels.activeSignIn)) as { state?: string } | null)?.state).toBe('waiting');
  });
  completion.resolve();
  await eventually(async () => {
    expect(await fixture.invoke(channels.activeSignIn)).toBeNull();
  });
  await fixture.beginQuit();
  await finishQuit(fixture);
  await expect(readFile(join(directory!, 'signin-hold.json'), 'utf8')).rejects.toThrow();
});
"""
s = s.rstrip('\n') + '\n' + tests
io.open(path, 'w', encoding='utf-8', newline='').write(s)
print('tests added')
