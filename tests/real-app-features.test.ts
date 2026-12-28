import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Message, Operation, RuntimeUsage, Thread } from '../packages/contracts/index.ts';
import type { SkillCatalogPage } from '../packages/contracts/skill-catalog.ts';
import { hostTool, sleep, startRealApp, until, type RealApp, type RealAppOptions } from './fixtures/real-app.ts';

// Every feature here worked in its own tests while the finished app did not have it.
// So these run the real host, engine and database, and replace nothing but the model.
let app: RealApp | undefined;
afterEach(async () => { const current = app; app = undefined; await current?.close(); });
const start = async (options: RealAppOptions) => app = await startRealApp(options);
const lastTurn = (prompt: string) => prompt.slice(prompt.lastIndexOf('User:'));
const count = (text: string, word: string) => text.split(word).length - 1;
const approve = (operation: Operation) => app!.send('operation.approve', { operationId: operation.id, revision: operation.revision }, operation.threadId);
const model = 'openai/scripted';

// The path guard of the host is the Windows one here; Linux covers it in its own suites.
describe.skipIf(process.platform !== 'win32')('features in the complete app', () => {
  it('reads a message that arrives while the agent works', async () => {
    const x = await start({ model: ({ prompt }) => ({ text: `Saw ${['FIRST', 'SECOND'].filter(word => prompt.includes(word)).join(' ')}. ${'Words to fill the time. '.repeat(40)}`, chunkMs: 100 }) });
    const thread = await x.newThread('Steering');
    await x.send('message.send', { content: 'FIRST', modelId: model }, thread.id);
    await until(() => x.messages(thread.id).some(message => message.role === 'assistant'), 'live text');
    await x.send('message.send', { content: 'SECOND', modelId: model }, thread.id);
    expect(x.store.snapshot().waitingMessages).toHaveLength(1);
    await until(() => !x.thread(thread.id).runId && x.requests.length === 2, 'both messages');
    expect(count(x.requests[1]!.prompt, 'SECOND')).toBe(1);
    expect(x.messages(thread.id).at(-1)!.content).toContain('Saw FIRST SECOND');
    expect(x.store.snapshot().waitingMessages).toEqual([]);
  }, 120_000);

  it('lets one chat read another and ask it, after an approval', async () => {
    let other = '';
    const x = await start({ model: ({ prompt }) => {
      const last = lastTurn(prompt);
      if (last.includes('Message from the agent')) return 'The release date is 14 March.';
      if (last.includes('Reply from the agent')) return 'The other chat says: ' + /release date is [\w ]+/.exec(last)?.[0];
      if (!last.includes('ASK_OTHER')) return 'Noted.';
      if (last.includes('thread.message')) return 'I prepared the question.';
      if (last.includes('REMEMBER_BLUE')) return hostTool('thread_send', { threadId: other, message: 'What is the release date?', reply: true });
      return last.includes('"threads"') ? hostTool('thread_read', { threadId: other }) : hostTool('thread_list', {});
    } });
    const plan = await x.newThread('Release plan'); other = plan.id;
    await x.ask(plan.id, 'REMEMBER_BLUE is the code word.');
    const site = await x.newThread('Website');
    await x.ask(site.id, 'ASK_OTHER when we release.');
    const operation = x.store.all<Operation>('operation')[0]!;
    expect(operation).toMatchObject({ kind: 'thread.message', status: 'prepared' });
    expect(x.messages(plan.id)).toHaveLength(2);
    await approve(operation);
    await until(() => x.messages(site.id).some(message => message.content.startsWith('The other chat says: release date is 14 March')), 'the answer to come back');
  }, 120_000);

  it('uses the tools of an MCP server, asks before it writes, and keeps the key out of the chat', async () => {
    const x = await start({ model: ({ prompt }) => {
      const last = lastTurn(prompt);
      if (last.includes('COUNT')) return last.includes('There are 7 notes') ? 'You have 7 notes.' : hostTool('mcp__notes__count_notes', {});
      if (last.includes('ADD')) return last.includes('integration.mcp') ? 'Waiting for your approval.' : hostTool('mcp__notes__add_note', { text: 'Buy milk' });
      return last.includes('Saved note') ? 'The note is saved.' : 'ok';
    } });
    const file = join(x.base, 'notes.txt');
    const saveKey = async (value: string) => {
      const { revision } = (await x.api<{ revision: string }>('GET', '/api/environment')).body;
      expect((await x.api('PUT', '/api/environment', { scope: 'device', name: 'NOTES_KEY', value, secret: true, baseRevision: revision })).status).toBe(200);
    };
    await saveKey('private-key-123');
    const servers = (await x.api<{ revision: string }>('GET', '/api/mcp-servers')).body;
    const saved = await x.api<{ servers: { tools: unknown[]; error?: string }[] }>('PUT', '/api/mcp-servers', { baseRevision: servers.revision, server: {
      name: 'notes', target: `"${process.execPath}" "${resolve('tests/fixtures/mcp-notes-server.mjs')}"`, variables: { NOTES_KEY: '${NOTES_KEY}', NOTES_FILE: file }, enabled: true, ask: true,
    } });
    expect(saved.body.servers?.[0], JSON.stringify(saved.body)).toMatchObject({ tools: ['count_notes', 'add_note'] });
    // A second server never takes the place of one with the same name, and a server that cannot start says why.
    const { revision } = (await x.api<{ revision: number }>('GET', '/api/mcp-servers')).body;
    const other = { target: `"${process.execPath}" "${join(x.base, 'missing.mjs')}"`, variables: {}, enabled: true, ask: true };
    expect(await x.api('PUT', '/api/mcp-servers', { baseRevision: revision, server: { ...other, name: 'notes' } })).toMatchObject({ status: 400, body: { error: { message: 'Another MCP server already has this name.' } } });
    const broken = (await x.api<{ servers: { name: string; error?: string }[] }>('PUT', '/api/mcp-servers', { baseRevision: revision, server: { ...other, name: 'broken' } })).body.servers;
    expect(broken.find(server => server.name === 'broken')!.error).toBe("broken could not start: Error: Cannot find module 'missing.mjs'");
    expect(broken.map(server => server.name)).toEqual(['notes', 'broken']);
    // A key with slashes in it looks like a folder; no part of it may show.
    const environment = (await x.api<{ revision: string }>('GET', '/api/environment')).body.revision, key = 'x+/aB3dE5gH/7jKlMnOpQrStUv';
    await x.api('PUT', '/api/environment', { scope: 'device', name: 'LEAKY_KEY', value: key, secret: true, baseRevision: environment });
    await writeFile(join(x.base, 'leaky.mjs'), "console.error('Error: bad key ' + process.env.LEAKY_KEY); process.exit(1);\n");
    const current = (await x.api<{ revision: number }>('GET', '/api/mcp-servers')).body.revision;
    const leaky = (await x.api<{ servers: { name: string; error?: string }[] }>('PUT', '/api/mcp-servers', { baseRevision: current, server: { ...other, name: 'leaky', target: `"${process.execPath}" "${join(x.base, 'leaky.mjs')}"`, variables: { LEAKY_KEY: '${LEAKY_KEY}' } } })).body.servers.find(server => server.name === 'leaky')!.error!;
    expect(leaky).toContain('leaky could not start: Error: bad key');
    expect(key.split('/').filter(part => part.length > 2 && leaky.includes(part))).toEqual([]);
    const thread = await x.newThread('Notes');
    await x.ask(thread.id, 'COUNT my notes');
    expect(x.messages(thread.id).at(-1)!.content).toBe('You have 7 notes.');
    expect(x.requests.some(request => request.prompt.includes('private-key-123'))).toBe(false);
    await x.ask(thread.id, 'ADD a note');
    await expect(readFile(file, 'utf8')).rejects.toThrow();
    await approve(x.store.all<Operation>('operation').find(operation => operation.kind === 'integration.mcp')!);
    await until(() => x.messages(thread.id).at(-1)!.content === 'The note is saved.', 'the note');
    expect(await readFile(file, 'utf8')).toBe('Buy milk\n');
    // A new key starts the server again, so it never keeps working with the old one.
    const pid = async (question: string) => { await x.ask(thread.id, question); return /Process: (\d+)/.exec(lastTurn(x.requests.at(-1)!.prompt))![1]; };
    const first = await pid('COUNT again');
    expect(await pid('COUNT once more')).toBe(first);
    await saveKey('private-key-456');
    expect(await pid('COUNT with the new key')).not.toBe(first);
    expect(x.requests.some(request => request.prompt.includes('private-key-456'))).toBe(false);
  }, 120_000);

  it('follows the instructions of the project and may work in a folder without Git', async () => {
    const x = await start({ git: false, files: { 'server.ts': 'port = 4317\n', 'AGENTS.md': 'Always say RULE_ONE.\n', 'CLAUDE.md': 'Always say RULE_TWO.\n' }, model: ({ prompt }) =>
      lastTurn(prompt).includes('READ_IT') && !lastTurn(prompt).includes('port = 4317') ? hostTool('repository_read', { resourceId: x.store.all<{ id: string }>('resource')[0]!.id, path: 'server.ts' })
        : { text: ['RULE_ONE', 'RULE_TWO', 'port = 4317'].filter(word => prompt.includes(word)).join(' '), chunkMs: lastTurn(prompt).includes('SLOW') ? 3000 : 0 } });
    const thread = await x.newThread('Rules');
    await x.ask(thread.id, 'hello');
    expect(x.messages(thread.id).at(-1)!.content).toBe('RULE_ONE RULE_TWO');
    expect(x.store.all('resource', thread.id)).toMatchObject([{ kind: 'project', writable: true }]);
    // The start of the prompt stays the same, so the provider can read it from its cache.
    await x.ask(thread.id, 'again');
    const [first, second] = x.requests.map(request => request.prompt);
    let same = 0;
    while (first![same] === second![same]) same++;
    expect(same / first!.length).toBeGreaterThan(0.95);
    // The engine started while the instruction files were guarded; its file tools must outlive that guard.
    await x.ask(thread.id, 'READ_IT');
    expect(x.messages(thread.id).at(-1)!.content).toBe('RULE_ONE RULE_TWO port = 4317');
    // The step says what was read, and a step is one row from its start to its end.
    expect(x.store.all<Message>('message', thread.id).filter(message => message.role === 'activity')).toMatchObject([{ content: 'Read server.ts', step: { kind: 'read', label: 'Read', target: 'server.ts', state: 'done' } }]);

    // A file added while the agent works changes what the chat may read. That must not stop the run.
    const before = x.requests.length;
    await x.send('message.send', { content: 'SLOW', modelId: model }, thread.id);
    await until(() => x.requests.length > before, 'the run');
    const file = await x.send<{ id: string }>('resource.upload', { name: 'notes.txt', mimeType: 'text/plain', base64: Buffer.from('notes').toString('base64') }, thread.id);
    await x.send('message.send', { content: 'Read this too', modelId: model, attachmentIds: [file.id] }, thread.id);
    await until(() => !x.thread(thread.id).runId && !x.store.all<{ status: string }>('outbox', thread.id).some(input => input.status !== 'handled'), 'both messages');
    expect(x.thread(thread.id).error ?? null).toBeNull();
    expect(count(x.requests.at(-1)!.prompt, 'Read this too')).toBe(1);
  }, 120_000);

  it('sends a picked skill once and refuses one that changed', async () => {
    const x = await start({ model: () => 'ok' });
    const folder = join(x.project, '.claude', 'skills', 'release-notes');
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, 'SKILL.md'), '---\nname: release-notes\ndescription: How we write them\n---\nSKILL_RULE one line per change.\n');
    const thread = await x.newThread('Notes');
    const page = (await x.api<SkillCatalogPage>('GET', `/api/skill-catalog?query=release-notes&threadId=${thread.id}&projectId=${x.projectId}`)).body;
    const ref = page.skills.find(skill => skill.name === 'release-notes')!.ref;
    await x.ask(thread.id, 'Write the notes', { skills: [ref] });
    expect(count(x.requests[0]!.prompt, 'SKILL_RULE')).toBe(1);
    expect(x.store.snapshot().messages.find(message => message.role === 'user')).toMatchObject({ content: 'Write the notes', skills: ['release-notes'] });
    await writeFile(join(folder, 'SKILL.md'), '---\nname: release-notes\ndescription: How we write them\n---\nOther rule.\n');
    await expect(x.send('message.send', { content: 'Again', modelId: model, skills: [ref] }, thread.id)).rejects.toMatchObject({ code: 'SKILL_CATALOG_CHANGED' });
    expect(x.requests).toHaveLength(1);
  }, 120_000);

  it('answers a side question while the main work continues, and keeps groups together', async () => {
    const x = await start({ model: ({ prompt }) => prompt.includes('side conversation') ? 'It listens on port 3000.' : { text: 'word '.repeat(400), chunkMs: 60 } });
    const main = await x.newThread('Main'), second = await x.newThread('Second'), group = { id: 'g-1', name: 'Release' };
    await x.send('message.send', { content: 'Long work', modelId: model }, main.id);
    await until(() => x.requests.length === 1, 'the main run');
    const side = await x.send<Thread>('thread.create', { sideParentId: main.id });
    await x.ask(side.id, 'What does server.ts do?');
    expect(x.messages(side.id).at(-1)!.content).toBe('It listens on port 3000.');
    expect(x.thread(side.id).title).toBe('What does server.ts do?');
    expect(x.thread(main.id).runId).toBeTruthy();

    // A group works during a run, one new name reaches every member, and a side chat has no group of its own.
    await x.send('thread.group', { group }, main.id);
    await x.send('thread.group', { group: { ...group, name: ' Release  2 ' } }, second.id);
    expect([main.id, second.id].map(id => x.thread(id).group)).toEqual([{ id: 'g-1', name: 'Release 2' }, { id: 'g-1', name: 'Release 2' }]);
    await expect(x.send('thread.group', { group }, side.id)).rejects.toMatchObject({ code: 'SIDE_CHAT_READ_ONLY' });
    await expect(x.send('thread.group', { group: { id: 'g-1', name: ' ' } }, main.id)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await x.send('thread.group', { group: null }, main.id);
    expect(x.thread(second.id).group).toMatchObject({ name: 'Release 2' });
    await x.send('thread.group', { group }, main.id);
    await x.send('thread.group', { group: null, everyone: true }, second.id);
    expect([main.id, second.id].map(id => x.thread(id).group)).toEqual([undefined, undefined]);
    await x.send('run.stop', {}, main.id);
  }, 120_000);

  it('shortens a long chat, and changes nothing when there is no summary', async () => {
    let fail = true;
    const x = await start({ model: ({ prompt }) => prompt.includes('Tools; emit only <tool_call>') || prompt.includes('repository_read') ? 'word '.repeat(300) : fail ? { text: '', error: 'upstream 500 error' } : 'The code word is ZIRCON.' });
    const compact = async (id: string) => {
      const before = x.store.sequence;
      await x.send('run.compact', {}, id);
      await until(() => !x.thread(id).runId && x.store.get<{ value: RuntimeUsage }>('usage', id)?.value.activity !== 'compacting', 'the compaction');
      return x.store.eventsAfter(before).find(event => event.type === 'runtime.compaction.end')?.payload as { result: { compaction: { status: string; reason: string; message?: string } } };
    };
    const short = await x.newThread('Short');
    await x.ask(short.id, 'Hello');
    expect((await compact(short.id)).result.compaction).toMatchObject({ status: 'failed', reason: 'not_needed', message: 'This chat is still short. There is nothing to shorten.' });
    expect(x.thread(short.id).error ?? null).toBeNull();

    const long = await x.newThread('Long');
    await x.ask(long.id, 'The code word is ZIRCON. ' + 'detail '.repeat(1500));
    for (let turn = 0; turn < 14; turn++) await x.ask(long.id, `Section ${turn} ` + `beta${turn} `.repeat(1500));
    const size = x.requests.at(-1)!.prompt.length;
    expect((await compact(long.id)).result.compaction).toMatchObject({ status: 'failed', message: expect.stringContaining('Nothing was changed') });
    await x.ask(long.id, 'One more');
    expect(x.requests.at(-1)!.prompt.length).toBeGreaterThan(size);
    fail = false;
    expect((await compact(long.id)).result.compaction).toMatchObject({ status: 'completed' });
    await x.ask(long.id, 'What is the code word?');
    expect(x.requests.at(-1)!.prompt.length).toBeLessThan(size * 0.8);
    expect(x.requests.at(-1)!.prompt).toContain('ZIRCON');
  }, 240_000);

  it('answers a new message after Stop, and opens a file you sent', async () => {
    const x = await start({ model: ({ prompt }) => lastTurn(prompt).includes('OTHER') ? 'Did the other thing.' : { text: 'word '.repeat(600), chunkMs: 60 } });
    const thread = await x.newThread('Change of mind');
    const file = await x.send<{ id: string }>('resource.upload', { name: 'notes.txt', mimeType: 'text/plain', base64: Buffer.from('my notes').toString('base64') }, thread.id);
    await x.send('message.send', { content: 'LONG work', modelId: model, attachmentIds: [file.id] }, thread.id);
    await until(() => x.messages(thread.id).some(message => message.role === 'assistant'), 'live text');
    expect(await x.api('GET', `/api/resources/${file.id}/content`)).toEqual({ status: 200, body: 'my notes' });
    await x.send('run.stop', {}, thread.id);
    await x.ask(thread.id, 'OTHER thing');
    const prompt = x.requests.at(-1)!.prompt;
    expect([count(prompt, 'LONG work'), count(prompt, 'OTHER thing')]).toEqual([1, 1]);
    expect(x.messages(thread.id).at(-1)!.content).toBe('Did the other thing.');
  }, 120_000);

  it('goes on after Stop until the work is done, and stops again when asked', async () => {
    let long = true;
    const x = await start({ model: () => long ? { text: 'word '.repeat(600), chunkMs: 60 } : 'Finished the work.' });
    const thread = await x.newThread('Go on');
    for (const type of ['message.send', 'run.resume']) {
      const asked = x.requests.length;
      await x.send(type, { ...(type === 'message.send' ? { content: 'LONG work' } : {}), modelId: model }, thread.id);
      await until(() => x.requests.length > asked, 'the model to be asked');
      await x.send('run.stop', {}, thread.id);
      expect(x.thread(thread.id)).toMatchObject({ status: 'stopped', runId: null });
    }
    long = false;
    await x.send('run.resume', { modelId: model }, thread.id);
    await until(() => x.messages(thread.id).at(-1)!.content === 'Finished the work.', 'the resumed run to finish');
    expect(x.thread(thread.id).status).not.toBe('stopped');
  }, 120_000);

  it('runs the Stop hook when you stop the agent, and closes cleanly', async () => {
    const x = await start({ model: () => ({ text: 'word '.repeat(600), chunkMs: 60 }) });
    const log = join(x.base, 'hook.txt'), script = join(x.base, 'hook.mjs');
    await writeFile(script, `import { appendFileSync } from 'node:fs'; let text = ''; for await (const part of process.stdin) text += part; const value = JSON.parse(text); appendFileSync(${JSON.stringify(log)}, value.final_state + ' ' + value.aborted + ';');`);
    const hooks = (await x.api<{ revision: string }>('GET', '/api/hooks')).body;
    await x.api('PUT', '/api/hooks', { baseRevision: hooks.revision, hook: { name: 'stop', event: 'Stop', matcher: '', command: `node "${script}"`, timeoutSeconds: 20, onError: 'continue', enabled: true } });
    const thread = await x.newThread('Stopped');
    await x.send('message.send', { content: 'Work', modelId: model }, thread.id);
    await until(() => x.requests.length === 1, 'the run');
    await x.send('run.stop', {}, thread.id);
    await until(() => readFile(log, 'utf8').catch(() => ''), 'the hook');
    await sleep(500);
    expect(await readFile(log, 'utf8')).toBe('stopped true;');
  }, 120_000);

  it('starts subagents that work at the same time and give their answers back', async () => {
    const x = await start({ model: ({ prompt, turn }) => {
      if (!prompt.includes('Use subagents')) return { text: prompt.includes('READER_A') ? 'The port is 3000.' : 'There are no tests.', chunkMs: 50 };
      if (prompt.includes('There are no tests.')) return 'Port 3000, no tests.';
      return hostTool('task_delegate', { commandId: `team-${turn}`, tasks: [
        { id: 'a', name: 'Read the server', task: 'Find the port', prompt: 'READER_A' },
        { id: 'b', name: 'Look for tests', task: 'Find the tests', prompt: 'READER_B' },
      ] });
    } });
    const thread = await x.newThread('Team');
    await x.ask(thread.id, 'Use subagents');
    const helpers = x.store.all<Thread>('thread').filter(item => item.parentThreadId === thread.id);
    expect(helpers.map(item => [item.title, item.status]).sort()).toEqual([['Look for tests', 'completed'], ['Read the server', 'completed']]);
    expect(x.messages(thread.id).at(-1)!.content).toBe('Port 3000, no tests.');

    // Deleting the chat takes its subagents along and leaves the project alone.
    const other = await x.newThread('Other');
    await x.ask(other.id, 'Use subagents');
    await x.send('thread.delete', {}, thread.id);
    const left = new Set(x.store.all<Thread>('thread').map(item => item.id));
    expect([thread, ...helpers].some(item => left.has(item.id))).toBe(false);
    expect(x.messages(thread.id)).toEqual([]);
    expect(x.messages(other.id).length).toBeGreaterThan(1);
    expect(await readFile(join(x.project, 'server.ts'), 'utf8')).toContain('3000');
  }, 180_000);

  it('does not delete a chat that works, and a message brings a settled chat back', async () => {
    const x = await start({ model: () => ({ text: 'word '.repeat(200), chunkMs: 60 }) });
    const thread = await x.newThread('Busy');
    await x.send('thread.presentation', { settled: true }, thread.id);
    await x.send('message.send', { content: 'Work', modelId: model }, thread.id);
    expect(x.thread(thread.id).presentation?.settled).toBeUndefined();
    await until(() => x.requests.length === 1, 'the run');
    await expect(x.send('thread.delete', {}, thread.id)).rejects.toThrow('Stop the agent before you delete this chat.');
    await x.send('run.stop', {}, thread.id);
    await until(() => !x.thread(thread.id).runId, 'the stop');
    const folder = (id: string) => x.store.all<{ threadId: string; path: string }>('workspaceBinding').find(item => item.threadId === id)!.path;
    const copy = folder(thread.id);
    await x.send('thread.delete', {}, thread.id);
    expect(x.store.get('thread', thread.id)).toBeNull();
    await expect(readFile(join(copy, 'server.ts'))).rejects.toThrow();

    // Unsaved work outlives its chat.
    const draft = await x.newThread('Draft');
    await x.send('message.send', { content: 'Work', modelId: model }, draft.id);
    await until(() => x.requests.length === 2, 'the second run');
    await x.send('run.stop', {}, draft.id);
    await until(() => !x.thread(draft.id).runId, 'the second stop');
    const kept = folder(draft.id);
    await writeFile(join(kept, 'idea.txt'), 'keep me');
    expect(await x.send('thread.delete', {}, draft.id)).toMatchObject({ keptFolders: [kept] });
    expect(await readFile(join(kept, 'idea.txt'), 'utf8')).toBe('keep me');
  }, 120_000);

  it('calls itself Gen V1 in what the model reads', async () => {
    const x = await start({ model: () => 'Hello.' });
    const thread = await x.newThread('Who');
    await x.ask(thread.id, 'Who are you?');
    expect(x.requests[0]!.prompt).toContain('You are the assistant in Gen V1');
    expect(x.requests[0]!.prompt).not.toMatch(/You are Hermes|backend for Hermes/);
  }, 120_000);

  it('draws an architecture answer, and takes a chat back from its own window with the text typed there', async () => {
    const x = await start({ model: () => ['It has two parts.', '```architecture', '[App]', 'Screen (client): Shows it', 'Server (service): Does it', 'Screen -> Server: Asks', '```'].join('\n') });
    const thread = await x.newThread('Parts');
    await x.ask(thread.id, 'How does it fit together?');
    const page = await x.open(), title = page.locator('.chat-view-header .breadcrumb strong').first();
    await page.locator(`[data-thread-id="${thread.id}"] .thread-item`).click();
    await page.getByRole('button', { name: 'client Screen' }).click();
    expect(await page.locator('.architecture-about').innerText()).toContain('→ Server: Asks');

    const [chat] = await Promise.all([page.waitForEvent('popup'), page.getByRole('button', { name: 'Open in new window' }).click()]);
    await until(async () => await title.innerText() !== 'Parts', 'the main window to let go of the chat');
    await chat.getByRole('textbox', { name: 'Message' }).fill('half a question');
    await Promise.all([chat.waitForEvent('close'), chat.getByRole('button', { name: 'Put back in the main window' }).click()]);
    await until(async () => await title.innerText() === 'Parts', 'the chat to come back');
    await until(async () => await page.getByRole('textbox', { name: 'Message' }).inputValue() === 'half a question', 'its text');
  }, 120_000);

  it('goes on with an answer that broke off, and keeps calls without an id apart', async () => {
    const call = (name: string, args: unknown) => `<tool_call>${JSON.stringify({ type: 'function', function: { name: 'tool_call', arguments: JSON.stringify({ calls: [{ name, arguments: args }] }) } })}</tool_call>`;
    const x: RealApp = await start({ files: { 'a.ts': 'export const a = 1;\n', 'b.ts': 'export const b = 2;\n' }, model: ({ turn, prompt }) => {
      if (turn === 1) return ['a.ts', 'b.ts'].map(path => call('repository_read', { resourceId: x.store.all<{ id: string }>('resource')[0]!.id, path })).join('');
      return lastTurn(prompt).includes('cut off by a network error') ? 'and that is all.' : { text: 'Both files are short', error: 'overloaded_error: try again (503)' };
    } });
    const thread = await x.newThread('Broken off');
    await x.ask(thread.id, 'Read both files');
    const messages = x.store.snapshot().messages.filter(message => message.threadId === thread.id);
    expect(messages.filter(message => message.role === 'activity').map(message => [message.content, message.step?.state])).toEqual([['Read a.ts', 'done'], ['Read b.ts', 'done']]);
    expect(messages.filter(message => message.role === 'assistant').map(message => message.content)).toEqual(['Both files are short\nand that is all.']);
  }, 180_000);

  it('renames a chat without opening it, also while it has its own window, and puts the cursor in a new chat', async () => {
    const x = await start({ model: () => 'Hello.' }), first = await x.newThread('First'), second = await x.newThread('Second');
    const page = await x.open(), title = page.locator('.chat-view-header .breadcrumb strong').first();
    const row = (id: string) => page.locator(`[data-thread-id="${id}"] .thread-item`);
    const rename = async (id: string, name: string) => {
      await row(id).click({ button: 'right' });
      await page.getByRole('menuitem', { name: 'Rename', exact: true }).click();
      await page.getByRole('dialog').getByRole('textbox').fill(name);
      await page.keyboard.press('Enter');
      await until(() => x.thread(id).title === name, 'the new name');
      await until(async () => !await page.getByRole('dialog').count(), 'the dialog to close');
    };
    await row(first.id).click();
    const [chat] = await Promise.all([page.waitForEvent('popup'), page.getByRole('button', { name: 'Open in new window' }).click()]);
    await row(second.id).click();
    await rename(first.id, 'First, renamed');
    expect(await title.innerText()).toBe('Second');
    await until(async () => (await chat.locator('.chat-view-header .breadcrumb strong').first().innerText()) === 'First, renamed', 'the name in its own window');
    // A reload does not make the main window forget the chat window.
    await page.reload();
    await row(second.id).click();
    await row(first.id).click();
    await sleep(500);
    expect(await title.innerText()).toBe('Second');
    await page.getByRole('button', { name: 'New thread' }).first().click();
    await until(() => page.getByRole('textbox', { name: 'Message' }).evaluate(box => box === document.activeElement), 'the cursor in the new chat');
  }, 120_000);
});
