import { afterEach, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../packages/storage/store.ts';
import type { Thread } from '../packages/contracts/index.ts';
import { ProjectTools, type WorkspaceBinding } from '../packages/workspace/tools.ts';
import { GitHubTools } from '../packages/workspace/github.ts';
import type { TerminalHost } from '../packages/workspace/terminal.ts';
import { WorkspaceActionOutcomes } from '../packages/workspace/action-outcomes.ts';
import {
  workspaceActionPayloadSchemas,
  createdPullRequestResultSchema,
  type WorkspaceActionEnvelope,
  type WorkspaceActionOperation,
} from '../packages/contracts/workspace-action-outcomes.ts';

// Windows native-guard custody and real-git fixture setup can exceed one minute under full-suite load; keep other platforms strict.
const outcomeTestTimeoutMs = process.platform === 'win32' ? 180000 : 60000;
vi.setConfig({ testTimeout: outcomeTestTimeoutMs });

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const close of cleanup.splice(0).reverse()) await close();
});

it('accepts canonical Unicode review text without normalizing a leading BOM or whitespace', () => {
  const body = '\uFEFF\u00e9\u{1f680}\r\n  Literal\\n  ';
  const payload = { number: 12, event: 'COMMENT', body, head: 'a'.repeat(40), revision: 'b'.repeat(64) };
  expect(() => workspaceActionPayloadSchemas['review-pr'].parse(payload)).not.toThrow();
  expect(workspaceActionPayloadSchemas['review-pr'].parse(payload).body).toBe('\uFEFF\u00e9\u{1f680}\r\n  Literal\\n  ');
});
it('bounds created receipt URLs to their repository while preserving canonical case differences',()=>{
 const result={url:'https://github.com/example/fixture/pull/14',repo:'Example/Fixture',head:'a'.repeat(40),revision:'b'.repeat(64)};expect(createdPullRequestResultSchema.parse(result)).toEqual(result);
 for(const url of ['https://evil.example/example/fixture/pull/14','https://github.com/other/fixture/pull/14','https://github.com/example/fixture/pull/14?token=private','https://github.com@example.invalid/example/fixture/pull/14'])expect(createdPullRequestResultSchema.safeParse({...result,url}).success).toBe(false);
});
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'gen-action-outcome-')),
    path = join(root, 'repo'),
    data = join(root, 'data');
  await mkdir(path);
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', path, ...args], { windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  git('init');
  git('config', 'user.name', 'Fixture');
  git('config', 'user.email', 'fixture@example.invalid');
  await writeFile(join(path, 'one.txt'), 'first\n');
  git('add', '.');
  git('commit', '-m', 'Initial');
  git('remote', 'add', 'origin', 'https://github.com/example/fixture.git');
  let store = new Store(data),
    projects = new ProjectTools(store, { git: process.platform === 'win32' ? 'C:/Program Files/Git/cmd/git.exe' : 'git' });
  const connected = await projects.connect({ id: randomUUID(), type: 'workspace.project.connect', payload: { name: 'Fixture', path } }),
    projectId = (connected.result as { projects: { id: string }[] }).projects[0]!.id;
  const thread = {
    id: 'main',
    title: 'Main',
    projectId,
    projectName: 'Fixture',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    status: 'ready' as const,
    epoch: 0,
    runId: null,
    modelId: null,
    sessionPath: null,
    kind: 'main' as const,
  };
  store.internal('fixture', null, () => store.put('thread', thread.id, thread.id, thread));
  await projects.prepareWorkspace(thread);
  const binding = await projects.binding(projectId, thread.id);
  await mkdir(join(data, 'github'), { recursive: true });
  await writeFile(
    join(data, 'github', 'credentials.json'),
    JSON.stringify({ version: 1, token: 'synthetic-profile-token', login: 'fixture' }),
  );
  let github = new GitHubTools(projects, {} as TerminalHost),
    outcomes = new WorkspaceActionOutcomes(projects, github);
  cleanup.push(async () => {
    await projects.dispose();
    store.close();
    if (!root.startsWith(join(tmpdir(), 'gen-action-outcome-'))) throw Error('Unexpected fixture path');
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  });
  return {
    root,
    path,
    data,
    projectId,
    thread,
    binding,
    get store() {
      return store;
    },
    get projects() {
      return projects;
    },
    get github() {
      return github;
    },
    get outcomes() {
      return outcomes;
    },
    async restart() {
      await projects.dispose();
      store.close();
      store = new Store(data);
      projects = new ProjectTools(store, { git: process.platform === 'win32' ? 'C:/Program Files/Git/cmd/git.exe' : 'git' });
      github = new GitHubTools(projects, {} as TerminalHost);
      outcomes = new WorkspaceActionOutcomes(projects, github);
    },
    async operation(type: WorkspaceActionEnvelope['type'] = 'stage') {
      const status = await projects.gitStatus(projectId, thread.id),
        comparison = await projects.gitComparison(projectId, thread.id, { scope: type === 'commit' ? 'staged' : 'worktree' });
      if (comparison.state !== 'ready' && comparison.state !== 'empty') throw Error('Fixture comparison failed');
      const payload: WorkspaceActionEnvelope['payload'] =
        type === 'create-pr'
          ? {title:'Private draft title',body:'Private draft description',base:'main',push:false,head:status.head,revision:status.revision}
          : type === 'review-pr'
          ? { number: 12, event: 'COMMENT' as const, body: 'private review text', head: status.head, revision: status.revision }
          : type === 'commit'
            ? { message: 'private commit message', expectedHead: status.head, revision: status.revision }
            : type === 'fetch' || type === 'pull'
              ? { expectedHead: status.head, revision: status.revision }
              : type === 'switch-branch'
              ? { branch: 'feature/x', source: 'local' as const, bringChanges: false, expectedHead: status.head, revision: status.revision }
              : type === 'create-branch'
                ? { name: 'feature/new', expectedHead: status.head, revision: status.revision }
                : { paths: ['one.txt'], expectedHead: status.head, revision: status.revision };
      const operation: WorkspaceActionOperation = {
        operationId: randomUUID(),
        operation: type,
        selection: {
          owner: { authority: { kind: 'local' }, projectId, threadId: thread.id },
          target:
            type === 'review-pr'
              ? { kind: 'pull-request', repo: 'example/fixture', number: 12 }
              : { kind: 'local', scope: type === 'commit' ? 'staged' : 'worktree' },
        },
        comparison:
          type === 'review-pr'
            ? {
                kind: 'pull-request',
                id: 'e'.repeat(64),
                repo: 'example/fixture',
                number: 12,
                pullRequestId: 'PR_fixture',
                baseOid: status.head,
                headOid: status.head,
                mergeBaseOid: status.head,
                baseRef: 'main',
                headRef: status.branch,
                semantics: 'merge-base',
              }
            : comparison.value.identity,
        action: { head: status.head, revision: status.revision, branch: status.branch },
        payload: payload as WorkspaceActionOperation['payload'],
      };
      return {
        operation,
        input: { id: operation.operationId, type, payload, threadId: thread.id } satisfies WorkspaceActionEnvelope,
        status,
      };
    },
  };
}

it('a create preflight refusal is not-applied and permits a fresh reviewed intent',async()=>{
 const f=await fixture(),{input,status}=await f.operation('create-pr');let remoteHead='0'.repeat(40),writes=0;
 const run=vi.fn(async(_path:string,args:string[])=>{if(args[0]==='api')return JSON.stringify({object:{sha:remoteHead}});if(args[0]==='pr'&&args[1]==='create'){writes++;return'https://github.com/example/fixture/pull/14';}if(args[0]==='pr'&&args[1]==='view')return JSON.stringify({headRefOid:status.head});throw Error('Unexpected synthetic CLI call');});
 (f.github as unknown as {run:typeof run}).run=run;
 expect(await f.outcomes.execute(f.projectId,input)).toEqual({state:'not-applied'});expect(writes).toBe(0);
 remoteHead=status.head;expect(await f.outcomes.execute(f.projectId,input)).toEqual({state:'not-applied'});expect((await f.outcomes.execute(f.projectId,{...input,id:randomUUID()})).state).toBe('confirmed');expect(writes).toBe(1);
});
it('retains an uncertain create command across restart without repeating its effect',async()=>{
 const f=await fixture(),{input}=await f.operation('create-pr');let writes=0;
 vi.spyOn(f.github,'create').mockImplementation(async(_project,_thread,_input,beforeWrite)=>{beforeWrite?.();writes++;throw Error('Synthetic lost remote acknowledgment');});
 expect(await f.outcomes.execute(f.projectId,input)).toEqual({state:'uncertain'});expect(writes).toBe(1);
 await f.restart();const repeated=vi.spyOn(f.github,'create');expect(await f.outcomes.execute(f.projectId,input)).toEqual({state:'uncertain'});expect(repeated).not.toHaveBeenCalled();expect(writes).toBe(1);
});
it('keeps a post-push create failure uncertain without pushing the original intent again',async()=>{
 const f=await fixture(),prepared=await f.operation('create-pr'),input={...prepared.input,payload:{...prepared.input.payload,push:true}};let pushes=0;
 const git=f.projects.git.bind(f.projects);vi.spyOn(f.projects,'git').mockImplementation(async(...args)=>{if(args[1].includes('push')){pushes++;return'';}return git(...args);});
 const run=vi.fn(async(_path:string,args:string[])=>{if(args[0]==='api')return JSON.stringify({object:{sha:'0'.repeat(40)}});throw Error('The create call must not follow a mismatched pushed branch');});(f.github as unknown as {run:typeof run}).run=run;
 expect(await f.outcomes.execute(f.projectId,input)).toEqual({state:'uncertain'});expect(pushes).toBe(1);expect(await f.outcomes.execute(f.projectId,input)).toEqual({state:'uncertain'});expect(pushes).toBe(1);
});
it('recovers an admitted legacy create receipt without a new effect or extra result fields',async()=>{
 const f=await fixture(),{input,status}=await f.operation('create-pr'),result={url:'https://github.com/example/fixture/pull/14',head:status.head,revision:status.revision,repo:'example/fixture'};
 const receipt=f.store.command({...input,type:'project.create-pr',payload:{...input.payload,projectId:f.projectId}},()=>result),create=vi.spyOn(f.github,'create');
 expect(await f.outcomes.execute(f.projectId,input)).toEqual({state:'confirmed',receipt});expect(create).not.toHaveBeenCalled();
});
it('refuses a recovered PR request whose pinned repository changed',async()=>{
 const f=await fixture(),{input}=await f.operation('create-pr'),create=vi.spyOn(f.github,'create');
 expect(await f.outcomes.execute(f.projectId,{...input,payload:{...input.payload,repo:'other/repository'}})).toEqual({state:'revoked'});expect(create).not.toHaveBeenCalled();
});
it('never publishes a created result for a different repository or reviewed revision',async()=>{
 const f=await fixture(),{input,status}=await f.operation('create-pr');
 vi.spyOn(f.github,'create').mockImplementation(async(_project,_thread,_input,beforeWrite)=>{beforeWrite?.();return{url:'https://github.com/other/repository/pull/14',head:status.head,revision:status.revision,repo:'other/repository'};});
 expect(await f.outcomes.execute(f.projectId,input)).toEqual({state:'uncertain'});const receipt=f.store.receipt({...input,type:'project.create-pr',payload:{...input.payload,projectId:f.projectId}});expect(receipt).toBeNull();
});

// Only the external CLI edge is simulated; tool validation and private input handling stay real.
function remote(f: Awaited<ReturnType<typeof fixture>>, post: (body: unknown) => Promise<unknown>) {
  const run = vi.fn(async (_path: string, args: string[]) => {
    if (args.includes('POST')) return JSON.stringify(await post(JSON.parse(await readFile(args[args.indexOf('--input') + 1]!, 'utf8'))));
    if (args[0] === 'pr' && args[1] === 'view') {
      const status = await f.projects.gitStatus(f.projectId, f.thread.id);
      return JSON.stringify({ number: 12, title: 'Change', url: 'https://github.com/example/fixture/pull/12', state: 'OPEN', headRefOid: status.head, headRefName: status.branch, isDraft: false, baseRefOid: '0'.repeat(40), files: [], reviews: [], statusCheckRollup: [] });
    }
    throw Error('Unexpected external CLI call');
  });
  (f.github as unknown as { run: typeof run }).run = run;
  return run;
}
function transformed(projectId: string, input: WorkspaceActionEnvelope) {
  return { ...input, type: 'project.' + input.type, payload: { ...input.payload, projectId } };
}

it('commits intent before local write and private result before event, then replays after Store restart', async () => {
  const f = await fixture();
  await writeFile(join(f.binding.path, 'one.txt'), 'private staged contents\n');
  const { input, operation } = await f.operation(),
    bound = f.projects.gitAction.bind(f.projects);
  const write = vi.spyOn(f.projects, 'gitAction').mockImplementation(async (...args) => {
    expect(f.store.get('workspaceActionOutcome', input.id)).toMatchObject({ status: 'started', command: transformed(f.projectId, input) });
    return bound(...args);
  });
  const events: unknown[] = [];
  f.store.subscribe((event) => {
    if (event.type === 'project.stage') {
      expect(f.store.get('workspaceActionOutcome', input.id)).toMatchObject({ status: 'confirmed', result: { gitWrite: true } });
      events.push(event);
    }
  });
  const first = await f.outcomes.execute(f.projectId, input);
  expect(first.state).toBe('confirmed');
  expect(write).toHaveBeenCalledTimes(1);
  expect(events).toHaveLength(1);
  expect(f.store.receipt(transformed(f.projectId, input))).toEqual(first.state === 'confirmed' ? first.receipt : null);
  await f.restart();
  const forbidden = vi.spyOn(f.projects, 'gitAction').mockRejectedValue(Error('must not write'));
  expect(await f.outcomes.inspect(operation)).toEqual({ state: 'confirmed' });
  expect(await f.outcomes.execute(f.projectId, input)).toEqual(first);
  expect(forbidden).not.toHaveBeenCalled();
}, outcomeTestTimeoutMs);

it('retains interrupted remote write as uncertain across restart without submitting it again', async () => {
  const f = await fixture(),
    { input, operation } = await f.operation('review-pr');
  let writes = 0;
  const bodies: unknown[] = [];
  remote(f, async (body) => {
    writes++;
    bodies.push(body);
    throw Error('network interrupted after remote acceptance');
  });
  expect(await f.outcomes.execute(f.projectId, input)).toEqual({ state: 'uncertain' });
  expect(bodies).toEqual([{ commit_id: operation.action.head, event: 'COMMENT', body: 'private review text' }]);
  await f.restart();
  const cli = remote(f, async () => {
    writes++;
    return { id: 99 };
  });
  expect(await f.outcomes.inspect(operation)).toEqual({ state: 'uncertain' });
  expect(await f.outcomes.execute(f.projectId, input)).toEqual({ state: 'uncertain' });
  expect(writes).toBe(1);
  expect(cli).not.toHaveBeenCalled();
  expect(f.store.receipt(transformed(f.projectId, input))).toBeNull();
}, outcomeTestTimeoutMs);

it('serializes same-ID attempts across separate Store connections without a double write', async () => {
  const f = await fixture(),
    { input, operation } = await f.operation('review-pr');
  let release!: () => void,
    entered!: () => void,
    writes = 0;
  const held = new Promise<void>((r) => (release = r)),
    started = new Promise<void>((r) => (entered = r));
  remote(f, async () => {
    writes++;
    entered();
    await held;
    return { id: 77, body: 'private response' };
  });
  const otherStore = new Store(f.data),
    other = new WorkspaceActionOutcomes(new ProjectTools(otherStore), f.github);
  cleanup.push(async () => otherStore.close());
  const pending = f.outcomes.execute(f.projectId, input);
  await started;
  try {
    expect(await other.execute(f.projectId, input)).toEqual({ state: 'uncertain' });
    expect(await other.inspect(operation)).toEqual({ state: 'uncertain' });
  } finally {
    release();
  }
  expect((await pending).state).toBe('confirmed');
  expect(writes).toBe(1);
  expect(await other.execute(f.projectId, input)).toMatchObject({ state: 'confirmed' });
}, outcomeTestTimeoutMs);

it.each(['payload', 'type', 'threadId', 'projectId'] as const)(
  'denies reuse of an ID with a changed %s',
  async (field) => {
    const f = await fixture(),
      { input } = await f.operation('review-pr');
    let writes = 0;
    remote(f, async () => {
      writes++;
      return { id: 77 };
    });
    expect((await f.outcomes.execute(f.projectId, input)).state).toBe('confirmed');
    const changed =
      field === 'payload'
        ? { ...input, payload: { ...input.payload, body: 'changed' } }
        : field === 'type'
          ? { ...input, type: 'commit' as const, payload: { message: 'changed', revision: 'b'.repeat(64), expectedHead: 'a'.repeat(40) } }
          : field === 'threadId'
            ? { ...input, threadId: undefined }
            : input;
    await expect(f.outcomes.execute(field === 'projectId' ? 'other' : f.projectId, changed)).rejects.toMatchObject({
      code: 'DUPLICATE_COMMAND',
    });
    expect(writes).toBe(1);
  },
  outcomeTestTimeoutMs,
);

it('inspects original payload/revision without current diff, review reads, or any write', async () => {
  const f = await fixture(),
    { input, operation } = await f.operation('review-pr');
  remote(f, async () => ({ id: 77 }));
  await f.outcomes.execute(f.projectId, input);
  const status = vi.spyOn(f.projects, 'gitStatus').mockRejectedValue(Error('must not read current diff')),
    review = vi.spyOn(f.github, 'review').mockRejectedValue(Error('must not post')),
    details = vi.spyOn(f.github, 'details').mockRejectedValue(Error('must not infer review text'));
  const seq = f.store.sequence;
  expect(await f.outcomes.inspect(operation)).toEqual({ state: 'confirmed' });
  await expect(f.outcomes.inspect({ ...operation, payload: { ...operation.payload, body: 'different body' } })).rejects.toMatchObject({
    code: 'DUPLICATE_COMMAND',
  });
  expect(await f.outcomes.inspect({ ...operation, action: { ...operation.action, revision: 'f'.repeat(64) } })).toEqual({
    state: 'uncertain',
  });
  expect(status).not.toHaveBeenCalled();
  expect(review).not.toHaveBeenCalled();
  expect(details).not.toHaveBeenCalled();
  expect(f.store.sequence).toBe(seq);
}, outcomeTestTimeoutMs);

it('returns revoked after working copy or account access changes, including confirmed receipts', async () => {
  const f = await fixture(),
    { input, operation } = await f.operation('review-pr');
  remote(f, async () => ({ id: 77 }));
  await f.outcomes.execute(f.projectId, input);
  const credential = join(f.data, 'github', 'credentials.json');
  await writeFile(credential, JSON.stringify({ version: 1, token: 'synthetic-other-account', login: 'other' }));
  expect(await f.outcomes.inspect(operation)).toEqual({ state: 'revoked' });
  expect(await f.outcomes.execute(f.projectId, input)).toEqual({ state: 'revoked' });
  await writeFile(credential, JSON.stringify({ version: 1, token: 'synthetic-profile-token', login: 'fixture' }));
  const binding = f.store.get<WorkspaceBinding>('workspaceBinding', f.binding.workspace!.id)!;
  f.store.internal('fixture.rebind', null, () =>
    f.store.put('workspaceBinding', binding.id, f.thread.id, { ...binding, branch: 'gen/changed-binding' }),
  );
  expect(await f.outcomes.inspect(operation)).toEqual({ state: 'revoked' });
  await rm(credential);
  expect(await f.outcomes.inspect(operation)).toEqual({ state: 'revoked' });
}, outcomeTestTimeoutMs);

it('keeps private intent, result, credentials and errors out of events, receipts and snapshots', async () => {
  const f = await fixture(),
    { input } = await f.operation('review-pr');
  remote(f, async () => ({ id: 77, body: 'secret remote response', privateKey: 'private-response-key' }));
  const result = await f.outcomes.execute(f.projectId, input);
  const publicData = JSON.stringify({
    result,
    snapshot: f.store.snapshot(),
    events: f.store.eventsAfter(0),
    receipts: f.store.db.prepare('SELECT body FROM receipts').all(),
  });
  for (const value of ['private review text', 'secret remote response', 'private-response-key', 'synthetic-profile-token', f.binding.path])
    expect(publicData).not.toContain(value);
  expect(f.store.get('workspaceActionOutcome', input.id)).toMatchObject({
    command: { payload: { body: 'private review text' } },
    result: { body: 'secret remote response' },
  });
}, outcomeTestTimeoutMs);

it('keeps missing and legacy records uncertain without adopting unbound receipts', async () => {
  const f = await fixture(),
    { input, operation } = await f.operation();
  expect(await f.outcomes.inspect(operation)).toEqual({ state: 'uncertain' });
  for (const status of ['started', 'succeeded']) {
    f.store.internal('fixture.legacy', null, () =>
      f.store.put('workspaceAction', input.id, f.thread.id, { status, command: transformed(f.projectId, input) }),
    );
    expect(await f.outcomes.inspect(operation)).toEqual({ state: 'uncertain' });
    expect(await f.outcomes.execute(f.projectId, input)).toEqual({ state: 'uncertain' });
  }
  f.store.command(transformed(f.projectId, input), () => ({ private: 'unbound legacy result' }));
  expect(await f.outcomes.inspect(operation)).toEqual({ state: 'uncertain' });
  expect(await f.outcomes.execute(f.projectId, input)).toEqual({ state: 'uncertain' });
  expect(f.store.get('workspaceActionOutcome', input.id)).toBeNull();
}, outcomeTestTimeoutMs);

it('records not-applied only after host rejection before starting and never restarts that ID', async () => {
  const f = await fixture(),
    { input, operation } = await f.operation('review-pr');
  let tokens = 0;
  const token = f.github.auth.token.bind(f.github.auth);
  vi.spyOn(f.github.auth, 'token').mockImplementation(async () => {
    tokens++;
    if (tokens === 2) throw Error('revoked before execution');
    return token();
  });
  const write = vi.spyOn(f.github, 'review');
  expect(await f.outcomes.execute(f.projectId, input)).toEqual({ state: 'not-applied' });
  expect(write).not.toHaveBeenCalled();
  vi.restoreAllMocks();
  await f.restart();
  expect(await f.outcomes.inspect(operation)).toEqual({ state: 'not-applied' });
  expect(await f.outcomes.execute(f.projectId, input)).toEqual({ state: 'not-applied' });
}, outcomeTestTimeoutMs);

it('keeps failures after started uncertain even when there is no receipt', async () => {
  const f = await fixture(),
    { input, operation } = await f.operation();
  vi.spyOn(f.projects, 'gitAction').mockRejectedValue(Error('unclassified failure after entering tool'));
  expect(await f.outcomes.execute(f.projectId, input)).toEqual({ state: 'uncertain' });
  expect(await f.outcomes.inspect(operation)).toEqual({ state: 'uncertain' });
  expect(f.store.receipt(transformed(f.projectId, input))).toBeNull();
}, outcomeTestTimeoutMs);

it('keeps completed external write uncertain if durable result commit fails', async () => {
  const f = await fixture(),
    { input, operation } = await f.operation('review-pr');
  let writes = 0;
  remote(f, async () => {
    writes++;
    return { id: 77 };
  });
  f.store.db.exec("CREATE TRIGGER fixture_receipt_failure BEFORE INSERT ON receipts BEGIN SELECT RAISE(ABORT,'fixture disk failure'); END");
  expect(await f.outcomes.execute(f.projectId, input)).toEqual({ state: 'uncertain' });
  await f.restart();
  expect(await f.outcomes.inspect(operation)).toEqual({ state: 'uncertain' });
  expect(await f.outcomes.execute(f.projectId, input)).toEqual({ state: 'uncertain' });
  expect(writes).toBe(1);
}, outcomeTestTimeoutMs);

it('recovers a confirmed review when the remote branch name differs from the managed local branch', async () => {
  const f = await fixture(),
    { input, operation } = await f.operation('review-pr');
  if (operation.comparison.kind !== 'pull-request') throw Error('Expected PR fixture');
  operation.comparison.headRef = 'feature/review';
  remote(f, async () => ({ id: 77 }));
  expect((await f.outcomes.execute(f.projectId, input)).state).toBe('confirmed');
  await f.restart();
  expect(await f.outcomes.inspect(operation)).toEqual({ state: 'confirmed' });
}, outcomeTestTimeoutMs);

it('keeps an active prepared reservation uncertain until its owner durably proves no execution began', async () => {
  const f = await fixture(),
    { input, operation } = await f.operation('review-pr');
  let tokens = 0,
    entered!: () => void,
    release!: () => void;
  const waiting = new Promise<void>((r) => (entered = r)),
    held = new Promise<void>((r) => (release = r)),
    token = f.github.auth.token.bind(f.github.auth);
  vi.spyOn(f.github.auth, 'token').mockImplementation(async () => {
    if (++tokens === 2) {
      entered();
      await held;
      throw Error('pre-execution rejection');
    }
    return token();
  });
  const pending = f.outcomes.execute(f.projectId, input);
  await waiting;
  try {
    expect(await f.outcomes.inspect(operation)).toEqual({ state: 'uncertain' });
    expect(await f.outcomes.execute(f.projectId, input)).toEqual({ state: 'uncertain' });
  } finally {
    release();
  }
  expect(await pending).toEqual({ state: 'not-applied' });
  expect(await f.outcomes.inspect(operation)).toEqual({ state: 'not-applied' });
}, outcomeTestTimeoutMs);

it('pins profile access while GitHubTools is awaiting remote validation', async () => {
  const f = await fixture(),
    { input } = await f.operation('review-pr');
  let writes = 0;
  const credential = join(f.data, 'github', 'credentials.json');
  const run = vi.fn(async (_path: string, args: string[]) => {
    if (args.includes('POST')) {
      writes++;
      return JSON.stringify({ id: 77 });
    }
    await expect(
      writeFile(credential, JSON.stringify({ version: 1, token: 'synthetic-switched-token', login: 'switched' })),
    ).rejects.toThrow();
    const status = await f.projects.gitStatus(f.projectId, f.thread.id);
    return JSON.stringify({ number: 12, title: 'Change', url: 'https://github.com/example/fixture/pull/12', state: 'OPEN', headRefOid: status.head, headRefName: status.branch, isDraft: false, baseRefOid: '0'.repeat(40), files: [], reviews: [], statusCheckRollup: [] });
  });
  (f.github as unknown as { run: typeof run }).run = run;
  expect((await f.outcomes.execute(f.projectId, input)).state).toBe('confirmed');
  expect(writes).toBe(1);
  expect(JSON.parse(await readFile(credential, 'utf8')).token).toBe('synthetic-profile-token');
}, outcomeTestTimeoutMs);

it('rejects a profile replaced between inspection identity capture and credential read', async () => {
  const f = await fixture(),
    { input, operation } = await f.operation('review-pr');
  remote(f, async () => ({ id: 77 }));
  await f.outcomes.execute(f.projectId, input);
  const credential = join(f.data, 'github', 'credentials.json'),
    token = f.github.auth.token.bind(f.github.auth);
  vi.spyOn(f.github.auth, 'token').mockImplementationOnce(async () => {
    await rename(credential, credential + '.previous');
    await writeFile(credential, JSON.stringify({ version: 1, token: 'synthetic-profile-token', login: 'fixture' }));
    return token();
  });
  expect(await f.outcomes.inspect(operation)).toEqual({ state: 'revoked' });
}, outcomeTestTimeoutMs);

it('supports local unstage and commit through the original revision and replays a commit without a second write', async () => {
  const f = await fixture();
  await writeFile(join(f.binding.path, 'one.txt'), 'private local change\n');
  const stage = await f.operation();
  expect((await f.outcomes.execute(f.projectId, stage.input)).state).toBe('confirmed');
  const unstage = await f.operation('unstage');
  expect((await f.outcomes.execute(f.projectId, unstage.input)).state).toBe('confirmed');
  expect((await f.projects.gitStatus(f.projectId, f.thread.id)).files[0]?.staged).toBe(false);
  const restage = await f.operation();
  await f.outcomes.execute(f.projectId, restage.input);
  const commit = await f.operation('commit');
  const result = await f.outcomes.execute(f.projectId, commit.input);
  expect(result.state).toBe('confirmed');
  const after = await f.projects.gitStatus(f.projectId, f.thread.id);
  expect(after.head).not.toBe(commit.status.head);
  expect(after.files).toHaveLength(0);
  expect(await f.outcomes.execute(f.projectId, commit.input)).toEqual(result);
  expect((await f.projects.gitStatus(f.projectId, f.thread.id)).head).toBe(after.head);
}, outcomeTestTimeoutMs);

it('fetch skips the head preflight, receipts a bounded summary and replays duplicates',async()=>{
 const f=await fixture(),{input,operation}=await f.operation('fetch');
 const sync:Awaited<ReturnType<typeof f.github.fetch>>={branch:'main',head:operation.action.head,revision:operation.action.revision,remote:null,upstream:null,ahead:null,behind:null,state:'no-remote',lastFetchedAt:null,blockers:['NO_REMOTE']};
 const call=vi.spyOn(f.github,'fetch').mockImplementation(async(_p,_t,beforeWrite)=>{beforeWrite?.();return sync;});
 const input2={...input,payload:{...input.payload,expectedHead:'0'.repeat(40)}},operation2={...operation,payload:input2.payload};
 const first=await f.outcomes.execute(f.projectId,input2);
 expect(call).toHaveBeenCalledTimes(1);
 expect(first.state).toBe('confirmed');
 expect((await f.outcomes.execute(f.projectId,input2))).toEqual(first);
 const replay=await f.outcomes.execute(f.projectId,input2);expect(replay.state).toBe('confirmed');
 expect(JSON.stringify(await f.outcomes.inspect(operation2))).toContain('confirmed');
 const confirmed=await f.outcomes.execute(f.projectId,input2);
 expect(confirmed.state).toBe('confirmed');
 if('receipt' in confirmed)expect(JSON.stringify(confirmed.receipt)).not.toContain('blockers'); // bounded summary only
},outcomeTestTimeoutMs);
it('fetch failure before the write edge is not-applied; pull failure after beginWrite stays uncertain',async()=>{
 const f=await fixture(),fetchOp=await f.operation('fetch'),pullOp=await f.operation('pull');
 const {HarnessError}=await import('../packages/contracts/index.ts');
 vi.spyOn(f.github,'fetch').mockRejectedValue(new HarnessError('FETCH_FAILED','Fetch failed: no route.'));
 expect((await f.outcomes.execute(f.projectId,fetchOp.input)).state).toBe('not-applied');
 vi.spyOn(f.github,'pull').mockImplementation(async(_p,_t,_payload,beforeWrite)=>{beforeWrite?.();throw new HarnessError('PULL_BLOCKED','Pull is not available.',{blockers:['DIVERGED']});});
 expect((await f.outcomes.execute(f.projectId,pullOp.input)).state).toBe('uncertain');
 expect((await f.outcomes.execute(f.projectId,pullOp.input)).state).toBe('uncertain'); // replayed, not re-pulled
 await f.restart();
 expect((await f.outcomes.execute(f.projectId,pullOp.input)).state).toBe('uncertain');
},outcomeTestTimeoutMs);
it('surfaces a fetch auth refusal with its real code after rolling the started marker back to not-applied',async()=>{
 const f=await fixture(),fetchOp=await f.operation('fetch');
 const {HarnessError}=await import('../packages/contracts/index.ts');
 vi.spyOn(f.github,'fetch').mockImplementation(async(_p,_t,beforeWrite)=>{beforeWrite?.();throw new HarnessError('GITHUB_AUTH_REQUIRED','Sign in to GitHub to fetch from this repository.');});
 await expect(f.outcomes.execute(f.projectId,fetchOp.input)).rejects.toMatchObject({code:'GITHUB_AUTH_REQUIRED'});
 expect(f.store.get<{status:string}>('workspaceActionOutcome',fetchOp.input.id)?.status).toBe('not-applied');
 // A fresh intent for the same fetch proceeds normally after the refusal.
 vi.spyOn(f.github,'fetch').mockImplementation(async(_p,_t,beforeWrite)=>{beforeWrite?.();return{branch:'main',head:fetchOp.operation.action.head,revision:fetchOp.operation.action.revision,remote:null,upstream:null,ahead:null,behind:null,state:'no-remote',lastFetchedAt:null,blockers:['NO_REMOTE']};});
 expect((await f.outcomes.execute(f.projectId,{...fetchOp.input,id:randomUUID()})).state).toBe('confirmed');
},outcomeTestTimeoutMs);

it('limits a discard payload to exactly one path', () => {
  const base = { expectedHead: 'a'.repeat(40), revision: 'b'.repeat(64) };
  expect(workspaceActionPayloadSchemas.discard.safeParse({ ...base, paths: ['one.txt'] }).success).toBe(true);
  for (const paths of [[], ['one.txt', 'two.txt']]) expect(workspaceActionPayloadSchemas.discard.safeParse({ ...base, paths }).success).toBe(false);
});
it('discards a tracked change once and replays the command without a second write', async () => {
  const f = await fixture(), trashed: string[] = [];
  f.projects.options.trash = async target => { trashed.push(target); await rm(target, { force: true }); };
  await writeFile(join(f.binding.path, 'one.txt'), 'private local change\n');
  const discard = await f.operation('discard');
  expect((await f.outcomes.execute(f.projectId, discard.input)).state).toBe('confirmed');
  expect(await readFile(join(f.binding.path, 'one.txt'), 'utf8')).toBe('first\n');
  expect(trashed).toHaveLength(0);
  expect((await f.outcomes.execute(f.projectId, discard.input)).state).toBe('confirmed');
  expect(await readFile(join(f.binding.path, 'one.txt'), 'utf8')).toBe('first\n');
}, 60000);
it('sends an untracked file to the configured bin and skips an absent working copy', async () => {
  const f = await fixture(), trashed: string[] = [];
  f.projects.options.trash = async target => { trashed.push(target); await rm(target, { force: true }); };
  await writeFile(join(f.binding.path, 'scratch.txt'), 'scratch\n');
  const discard = await f.operation('discard');
  discard.input = { ...discard.input, payload: { paths: ['scratch.txt'], expectedHead: discard.status.head, revision: discard.status.revision } };
  expect((await f.outcomes.execute(f.projectId, discard.input)).state).toBe('confirmed');
  expect(trashed.length).toBe(1);
  expect(trashed[0]).toBe(join(f.binding.path, 'scratch.txt'));
  // A file deleted between status and discard is a fresh REVISION_CHANGED, not a bin call.
  await writeFile(join(f.binding.path, 'one.txt'), 'changed\n');
  const stale = await f.operation('discard');
  stale.input = { ...stale.input, payload: { paths: ['gone.txt'], expectedHead: stale.status.head, revision: stale.status.revision } };
  const result = await f.outcomes.execute(f.projectId, stale.input);
  expect(result.state).toBe('uncertain');
  expect(trashed.length).toBe(1);
}, 60000);


it('parses valid switch-branch and create-branch payloads and rejects malformed ones', () => {
  const base = { revision: 'a'.repeat(64), expectedHead: 'b'.repeat(40) };
  const sw = workspaceActionPayloadSchemas['switch-branch'], cr = workspaceActionPayloadSchemas['create-branch'];
  expect(() => sw.parse({ ...base, branch: 'feature/x', source: 'local', bringChanges: false })).not.toThrow();
  expect(() => sw.parse({ ...base, branch: 'origin/fix', source: 'remote', bringChanges: true })).not.toThrow();
  expect(() => cr.parse({ ...base, name: 'release/1.0' })).not.toThrow();
  const badSwitch = [
    { branch: 'has\0nul', source: 'local', bringChanges: false },
    { branch: 'x'.repeat(251), source: 'local', bringChanges: false },
    { branch: 'ok', source: 'local', bringChanges: 'yes' },
    { branch: 'ok', source: 'local' },
    { branch: 'ok', source: 'upstream', bringChanges: false },
    { branch: '', source: 'local', bringChanges: false },
    { branch: 'ok', source: 'local', bringChanges: false, extra: 1 },
    { name: 'ok', source: 'local', bringChanges: false },
  ];
  for (const entry of badSwitch) expect(sw.safeParse({ ...base, ...entry }).success).toBe(false);
  const badCreate = [
    { name: 'has\0nul' },
    { name: 'x'.repeat(251) },
    { name: '' },
    { name: 'ok', extra: 1 },
    { name: 'ok', revision: 'nope' },
    { name: 'ok', expectedHead: 'nope' },
  ];
  for (const entry of badCreate) expect(cr.safeParse({ ...base, ...entry }).success).toBe(false);
  expect(sw.safeParse({ ...base, branch: 'latin-é', source: 'local', bringChanges: false }).success).toBe(true);
});

it('confirms a clean branch switch durably and replays the stored result', async () => {
  const f = await fixture(),
    wgit = (...args: string[]) => execFileSync('git', ['-C', f.binding.path, ...args], { windowsHide: true, encoding: 'utf8' }).trim();
  wgit('branch', 'feature/x');
  const { input, operation } = await f.operation('switch-branch'),
    result = await f.outcomes.execute(f.projectId, input);
  expect(result.state).toBe('confirmed');
  expect(wgit('branch', '--show-current')).toBe('feature/x');
  expect(await f.outcomes.execute(f.projectId, input)).toEqual(result);
  expect((await f.outcomes.inspect(operation)).state).toBe('confirmed');
}, 60000);

it('returns not-applied with the refusal code for guarded branch actions and never retries', async () => {
  const f = await fixture(),
    wgit = (...args: string[]) => execFileSync('git', ['-C', f.binding.path, ...args], { windowsHide: true, encoding: 'utf8' }).trim();
  wgit('branch', 'held');
  wgit('worktree', 'add', join(f.root, 'second'), 'held');
  const inUse = await f.operation('switch-branch');
  inUse.input.payload = { ...inUse.input.payload, branch: 'held' };
  const refused = await f.outcomes.execute(f.projectId, inUse.input);
  expect(refused.state).toBe('not-applied');
  expect(refused.state === 'not-applied' ? refused.error?.code : undefined).toBe('BRANCH_IN_USE');
  expect(await f.outcomes.execute(f.projectId, inUse.input)).toEqual(refused); // replay, no retry
  wgit('worktree', 'remove', join(f.root, 'second'));

  const badName = await f.operation('switch-branch');
  badName.input.payload = { ...badName.input.payload, branch: 'a..b' };
  expect((await f.outcomes.execute(f.projectId, badName.input)).state).toBe('not-applied');
  expect((await f.outcomes.execute(f.projectId, badName.input)).state).toBe('not-applied');

  f.store.internal('fixture', null, () => { const live = f.store.get<Thread>('thread', f.thread.id)!; f.store.put('thread', live.id, live.id, { ...live, runId: 'run-1' }); });
  const busy = await f.operation('create-branch');
  expect((await f.outcomes.execute(f.projectId, busy.input)).state).toBe('not-applied');
  f.store.internal('fixture', null, () => { const live = f.store.get<Thread>('thread', f.thread.id)!; f.store.put('thread', live.id, live.id, { ...live, runId: null }); });

  const exists = await f.operation('create-branch');
  exists.input.payload = { ...exists.input.payload, name: 'held' };
  const dup = await f.outcomes.execute(f.projectId, exists.input);
  expect(dup.state === 'not-applied' ? dup.error?.code : undefined).toBe('BRANCH_EXISTS');

  const create = await f.operation('create-branch'),
    created = await f.outcomes.execute(f.projectId, create.input);
  expect(created.state).toBe('confirmed');
  expect(wgit('branch', '--show-current')).toBe('feature/new');
}, 180000);
