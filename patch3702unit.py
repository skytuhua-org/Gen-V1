import io
path = 'tests/desktop-account-login.test.ts'
s = io.open(path, encoding='utf-8', newline='').read()
tests = """
it('re-publishes an adopted hold as blocked and recovers through explicit cancellation', async () => {
  const flows = createAccountLoginFlows(async () => { throw Error('unused'); });
  const held = flows.adoptHeld({ id: 'a'.repeat(32), providerId: 'openai', accountId: null, state: 'blocked', startedAt: new Date().toISOString(), updatedAt: new Date().toISOString(), message: 'held' });
  expect(held.state).toBe('blocked');
  expect(flows.isBusy()).toBe(true);
  await expect(flows.start('openai', null)).rejects.toThrow();
  const cancelled = await flows.cancel(held.id);
  expect(cancelled.state).toBe('cancelled');
  expect(flows.isBusy()).toBe(false);
  const retry = await flows.start('openai', null).catch(() => null);
  expect(retry).not.toBeNull();
});

it('keeps an adopted hold owned through application close instead of retiring it silently', async () => {
  const flows = createAccountLoginFlows(async () => { throw Error('unused'); });
  const held = flows.adoptHeld({ id: 'b'.repeat(32), providerId: 'openai', accountId: null, state: 'blocked', startedAt: new Date().toISOString(), updatedAt: new Date().toISOString(), message: 'held' });
  await flows.close();
  expect(flows.current()?.state).toBe('blocked');
  expect(flows.current()?.id).toBe(held.id);
});

it('refuses to adopt a hold while a live flow owns sign-in custody', async () => {
  const completion = deferred();
  const flows = createAccountLoginFlows(async () => ({ completion: completion.promise, cancel: async () => {} }));
  await flows.start('openai', null);
  expect(() => flows.adoptHeld({ id: 'c'.repeat(32), providerId: 'openai', accountId: null, state: 'blocked', startedAt: new Date().toISOString(), updatedAt: new Date().toISOString(), message: 'held' })).toThrow();
  completion.resolve();
});
"""
s = s.rstrip('\n') + '\n' + tests
io.open(path, 'w', encoding='utf-8', newline='').write(s)
print('unit tests added')
