import io
path = 'tests/desktop-restart-quit.test.ts'
s = io.open(path, encoding='utf-8', newline='').read()

# helper inserted before the first new test
old = """
it('quits in one bounded pass when sign-in teardown stays unconfirmed and preserves a durable hold', async () => {"""
new = """
async function pollUntilIdle(assertion: () => Promise<void>, turns = 200) {
  let last: unknown;
  for (let turn = 0; turn < turns; turn++) {
    try { await assertion(); return; } catch (error) { last = error; }
    await flushMicrotasks();
  }
  throw last instanceof Error ? last : Error('The desktop state did not settle');
}

it('quits in one bounded pass when sign-in teardown stays unconfirmed and preserves a durable hold', async () => {"""
assert old in s; s = s.replace(old, new, 1)

# swap the eventually() usages inside the four new tests for pollUntilIdle
s = s.replace("""  await eventually(async () => {
    expect(((await fixture.invoke(channels.activeSignIn)) as { state?: string } | null)?.state).toBe('waiting');
  });""", """  await pollUntilIdle(async () => {
    expect(((await fixture.invoke(channels.activeSignIn)) as { state?: string } | null)?.state).toBe('waiting');
  });""")
s = s.replace("""  await eventually(async () => {
    expect(((await first.invoke(channels.activeSignIn)) as { state?: string } | null)?.state).toBe('waiting');
  });""", """  await pollUntilIdle(async () => {
    expect(((await first.invoke(channels.activeSignIn)) as { state?: string } | null)?.state).toBe('waiting');
  });""")
s = s.replace("""  await eventually(async () => {
    expect(await fixture.invoke(channels.activeSignIn)).toBeNull();
  });""", """  await pollUntilIdle(async () => {
    expect(await fixture.invoke(channels.activeSignIn)).toBeNull();
  });""")
io.open(path, 'w', encoding='utf-8', newline='').write(s)
print('poll swapped')
