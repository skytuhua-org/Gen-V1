import { randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { HOST_URL, openHost, test, expect, type HostFixture } from '../host-fixture.ts';
import type { Page, Locator } from '@playwright/test';
import type { Operation, Thread } from '../../packages/contracts/index.ts';
import type { BackgroundWorkRecord } from '../../packages/core/background-work.ts';
import { __setCapabilityFlagForTests } from '../../packages/core/capability-flags.ts';
import { runProcess, type ForegroundProcessTimeoutOffer } from '../../packages/capabilities/process.ts';

const SCHEMA = { type: 'object', properties: { answer: { type: 'string', title: 'Answer' } }, required: ['answer'] };
const RESPOND_NAME = 'Respond to human step for Blocked host step';
const command = (type: string, payload: Record<string, unknown> = {}, threadId?: string) => ({ id: randomUUID(), type, payload, ...(threadId ? { threadId } : {}) });

async function seedHumanStep(host: HostFixture, requestId = `req-${randomUUID()}`, requiredAction: 'answer' | 'credential' = 'answer', ownerPatch: Partial<Thread> = {}) {
  __setCapabilityFlagForTests('jobs.backgroundV1', true);
  const thread = (await host.service.command(command('thread.create', { title: 'M10 human handoff' }))).result as Thread;
  if (Object.keys(ownerPatch).length) {
    host.store.internal('fixture.owner-bound-thread', thread.id, () => {
      const current = host.store.get<Thread>('thread', thread.id)!;
      host.store.put('thread', thread.id, thread.id, { ...current, ...ownerPatch });
    });
  }
  const work = (await host.service.command(command('background.work.admit', { kind: 'EXTERNAL_TASK', title: 'Blocked host step' }, thread.id))).result as BackgroundWorkRecord;
  const responseSchema = requiredAction === 'credential' ? {} : SCHEMA;
  await host.service.command(command('background.human.request', { requestId, questionRevision: 1, responseSchema, requiredAction, workId: work.workId }, thread.id));
  return { thread, work, requestId };
}

function patchThread(host: HostFixture, threadId: string, patch: Partial<Thread>) {
  host.store.internal('fixture.owner-change', threadId, () => {
    const current = host.store.get<Thread>('thread', threadId)!;
    host.store.put('thread', threadId, threadId, { ...current, ...patch });
  });
}

async function openBackgroundWork(page: Page, threadTitle = 'M10 human handoff'): Promise<Locator> {
  await openHost(page);
  await page.getByRole('button', { name: new RegExp(threadTitle) }).first().click();
  await page.getByRole('button', { name: 'Area actions', exact: true }).first().click();
  await page.getByRole('menuitem', { name: 'Editor: Background work', exact: true }).click();
  const surface = page.locator('.background-work');
  await expect(surface).toBeVisible();
  return surface;
}

const card = (page: Page, workId: string) => page.locator(`.background-card[data-work-id="${workId}"]`);
const humanCommands = (host: HostFixture, type: string) => host.commands.filter(value => value.type === type);

type TransferOfferApi = { offerForegroundTransfer: (operationId: string, offer: ForegroundProcessTimeoutOffer) => Promise<{ action: 'continue'; workId?: string } | { action: 'terminate' }> };

async function seedForegroundTransfer(host: HostFixture) {
  __setCapabilityFlagForTests('jobs.backgroundV1', true);
  const thread = (await host.service.command(command('thread.create', { title: 'M10 foreground transfer' }))).result as Thread;
  const releasePath = join(host.folder, 'release-transfer');
  const script = `const fs=require('fs'),release=${JSON.stringify(releasePath)};const timer=setInterval(()=>{if(fs.existsSync(release)){clearInterval(timer);process.stdout.write('browser-transfer-done',()=>process.exit(0));}},25);setTimeout(()=>process.exit(2),10000).unref();`;
  const argv = ['-e', script];
  const operation: Operation = {
    id: `op-browser-transfer-${randomUUID()}`, threadId: thread.id, revision: 1, kind: 'repository.test', description: 'browser transfer fixture',
    args: { executionBinding: { executable: { path: process.execPath, sha256: '0'.repeat(64) }, argv, cwd: { path: host.folder }, runtime: { foregroundWaitMs: 120_000, hardRuntimeMs: 600_000 } } },
    resourceIds: [], preconditions: {}, status: 'running', approved: true, createdAt: new Date().toISOString(),
  };
  host.store.internal('fixture.foreground-transfer-operation', thread.id, () => host.store.put('operation', operation.id, thread.id, operation));
  const result = await runProcess(process.execPath, argv, host.folder, new AbortController().signal, () => {}, 25, {}, 256 * 1024, undefined, offer =>
    (host.service as unknown as TransferOfferApi).offerForegroundTransfer(operation.id, offer));
  if (!result.transferred || !result.transferWorkId) throw new Error('The original process was not admitted to background custody: ' + JSON.stringify(result));
  const offered = host.store.get<Operation>('operation', operation.id);
  const transfer = offered?.foregroundTransfer;
  if (!offered || !transfer || transfer.state !== 'PENDING') throw new Error('The foreground transfer offer was not recorded');
  const completed: Operation = { ...offered, status: 'succeeded', result: { timedOut: result.timedOut, transferred: result.transferred, transferWorkId: result.transferWorkId, pid: result.pid } };
  host.store.internal('fixture.foreground-transfer-operation-settled', thread.id, () => host.store.put('operation', operation.id, thread.id, completed));
  return { thread, operation: completed, transfer, releasePath, pid: result.pid };
}

test.afterEach(() => { __setCapabilityFlagForTests('jobs.backgroundV1', undefined); });

test('actual App continues the original foreground process into owned background work', async ({ page, host }) => {
  test.setTimeout(60_000);
  const seeded = await seedForegroundTransfer(host);
  await openHost(page);
  await page.getByRole('button', { name: /M10 foreground transfer/ }).first().click();
  const decision = page.locator(`[data-operation-id="${seeded.operation.id}"]`);
  await expect(decision).toContainText('The foreground wait ended');
  await expect(decision).toContainText('never promises survival after Gen closes');
  const continueButton = decision.getByRole('button', { name: 'Continue in background', exact: true });
  await continueButton.focus();
  await expect(continueButton).toBeFocused();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');

  await expect.poll(() => host.store.get<Operation>('operation', seeded.operation.id)?.foregroundTransfer?.state).toBe('CONTINUED');
  await expect.poll(() => host.store.get<Operation>('operation', seeded.operation.id)?.foregroundTransfer?.revision).toBe(2);
  await expect(page.locator('.background-work')).toBeVisible();
  const workCard = card(page, seeded.transfer.workId);
  await expect(workCard).toBeVisible();
  await expect(workCard).toContainText(`pid ${seeded.pid}`);
  const transferCommands = host.commands.filter(value => value.type === 'operation.foregroundTransfer');
  expect(transferCommands.length).toBeGreaterThan(0);
  expect(new Set(transferCommands.map(value => value.id)).size).toBe(1);

  await writeFile(seeded.releasePath, 'release');
  await expect.poll(() => host.service.backgroundWork.work(seeded.transfer.workId).state, { timeout: 10_000 }).toBe('SETTLED');
  expect(host.service.backgroundWork.work(seeded.transfer.workId).outcome).toBe('SUCCEEDED');
  expect(host.service.backgroundWork.readOutput(seeded.transfer.workId, seeded.thread.id, 0).output).toContain('browser-transfer-done');
  expect(host.service.backgroundWork.work(seeded.transfer.workId).processIdentity?.pid).toBe(seeded.pid);
});

test('actual App supersedes the transfer choice when the original process finishes while focused', async ({ page, host }) => {
  test.setTimeout(60_000);
  const seeded = await seedForegroundTransfer(host);
  await openHost(page);
  await page.getByRole('button', { name: /M10 foreground transfer/ }).first().click();
  const decision = page.locator(`[data-operation-id="${seeded.operation.id}"]`);
  const continueButton = decision.getByRole('button', { name: 'Continue in background', exact: true });
  await continueButton.focus();
  await expect(continueButton).toBeFocused();

  await writeFile(seeded.releasePath, 'release');
  await expect.poll(() => host.store.get<Operation>('operation', seeded.operation.id)?.foregroundTransfer?.state, { timeout: 10_000 }).toBe('SUPERSEDED');
  await expect(decision).toContainText('The process finished before a transfer choice was needed.', { timeout: 10_000 });
  await expect(decision.getByRole('button', { name: 'Continue in background', exact: true })).toHaveCount(0);
  expect(host.commands.filter(value => value.type === 'operation.foregroundTransfer')).toEqual([]);
});

test('actual App binds one human response to the exact background request', async ({ page, host }) => {
  const seeded = await seedHumanStep(host);
  await openBackgroundWork(page);
  const owned = card(page, seeded.work.workId);
  await expect(owned).not.toContainText(seeded.requestId);
  await expect(owned).toContainText('Action needed');
  await expect(owned).toContainText('revision 1');
  await expect(owned.locator('.background-state').first()).toHaveText('Waiting for you');

  const beforeCommands = humanCommands(host, 'background.human.respond').length;
  const answer = owned.getByLabel('Answer');
  await answer.fill('proceed through the real host');
  await owned.getByRole('button', { name: RESPOND_NAME, exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect(owned.locator('.background-human')).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => document.activeElement?.closest('.background-card')?.getAttribute('data-work-id'))).toBe(seeded.work.workId);
  await expect(owned.locator('.background-state').first()).toHaveText('Waiting');
  expect(humanCommands(host, 'background.human.respond')).toHaveLength(beforeCommands + 1);
  expect(host.store.all('outbox')).toHaveLength(1);
  expect(host.store.all('approval')).toHaveLength(0);
});

test('actual App decline records cancellation without approval or follow-up', async ({ page, host }) => {
  const seeded = await seedHumanStep(host);
  await openBackgroundWork(page);
  const owned = card(page, seeded.work.workId);
  await owned.getByRole('button', { name: 'Decline' }).focus();
  await page.keyboard.press('Enter');
  await expect(owned.locator('.background-outcome')).toHaveText('Cancelled');
  expect(humanCommands(host, 'background.human.decline')).toHaveLength(1);
  expect(host.store.all('outbox')).toHaveLength(0);
  expect(host.store.all('approval')).toHaveLength(0);
  await expect.poll(() => page.evaluate(() => document.activeElement?.closest('.background-card')?.getAttribute('data-work-id'))).toBe(seeded.work.workId);
});

test('actual App IME composition cannot submit before composition end', async ({ page, host }) => {
  const seeded = await seedHumanStep(host);
  await openBackgroundWork(page);
  const owned = card(page, seeded.work.workId);
  const answer = owned.getByLabel('Answer');
  await answer.fill('han');
  await answer.focus();
  await answer.evaluate(element => element.dispatchEvent(new CompositionEvent('compositionstart', { data: 'han', bubbles: true })));
  await page.keyboard.press('Enter');
  await page.keyboard.press('Escape');
  expect(humanCommands(host, 'background.human.respond')).toHaveLength(0);
  await expect(answer).toHaveValue('han');
  await answer.evaluate(element => element.dispatchEvent(new CompositionEvent('compositionend', { data: '', bubbles: true })));
  await page.keyboard.press('Enter');
  await expect.poll(() => humanCommands(host, 'background.human.respond').length).toBe(1);
  expect(host.store.all('outbox')).toHaveLength(1);
});

test('actual App supersedes a dirty old revision instead of transferring its draft', async ({ page, host }) => {
  const seeded = await seedHumanStep(host);
  await openBackgroundWork(page);
  const owned = card(page, seeded.work.workId);
  await owned.getByLabel('Answer').fill('draft for superseded revision');
  await host.service.command(command('background.human.request', {
    requestId: seeded.requestId, questionRevision: 2, responseSchema: SCHEMA, requiredAction: 'answer', workId: seeded.work.workId,
  }, seeded.thread.id));
  await expect(owned.locator('.background-human')).toContainText('revision 2');
  await expect(owned.getByLabel('Answer')).toHaveValue('');
  expect(humanCommands(host, 'background.human.respond')).toHaveLength(0);

  await owned.getByLabel('Answer').fill('answer for current revision');
  await owned.getByRole('button', { name: RESPOND_NAME, exact: true }).click();
  await expect.poll(() => humanCommands(host, 'background.human.respond').length).toBe(1);
  const outbox = host.store.all<{ id: string; content: string }>('outbox');
  expect(outbox).toHaveLength(1);
  expect(outbox[0]!.content).toContain('answer for current revision');
  expect(outbox[0]!.content).not.toContain('draft for superseded revision');
});

const ownerDimensions: Array<{ name: string; change: Partial<Thread> }> = [
  { name: 'run identity', change: { runId: 'run-after-change' } },
  { name: 'epoch', change: { epoch: 9 } },
  { name: 'project', change: { projectId: 'project-after-change' } },
  { name: 'workspace', change: { workspaceId: 'workspace-after-change' } },
  { name: 'account binding', change: { accountId: 'account-after-change' } },
];

const ownerBeforeChange = {
  runId: 'run-before-change', epoch: 4, projectId: 'project-before-change', workspaceId: 'workspace-before-change', accountId: 'account-before-change',
};

for (const dimension of ownerDimensions) {
  test(`actual App denies a dirty response after ${dimension.name} changes`, async ({ page, host }) => {
    const seeded = await seedHumanStep(host, undefined, 'answer', ownerBeforeChange);
    await openBackgroundWork(page);
    const owned = card(page, seeded.work.workId);
    await owned.getByLabel('Answer').fill(`draft before ${dimension.name} change`);
    patchThread(host, seeded.thread.id, dimension.change);

    const respond = owned.getByRole('button', { name: RESPOND_NAME, exact: true });
    await respond.focus();
    await page.keyboard.press('Enter');
    await expect(owned.locator('.background-human [role="alert"]')).toContainText('can no longer receive this response');
    await expect(owned.locator('.background-state').first()).toHaveText('Waiting for you');
    await expect.poll(() => page.evaluate(() => document.activeElement?.closest('.background-card')?.getAttribute('data-work-id'))).toBe(seeded.work.workId);
    expect(humanCommands(host, 'background.human.respond')).toHaveLength(1);
    expect(host.store.all('outbox')).toHaveLength(0);
    expect(host.store.all('approval')).toHaveLength(0);

    const decline = owned.getByRole('button', { name: 'Decline' });
    await decline.focus();
    await page.keyboard.press('Enter');
    await expect(owned.locator('.background-human [role="alert"]')).toContainText('can no longer receive this response');
    await expect(owned.locator('.background-state').first()).toHaveText('Waiting for you');
    await expect.poll(() => page.evaluate(() => document.activeElement?.closest('.background-card')?.getAttribute('data-work-id'))).toBe(seeded.work.workId);
    expect(humanCommands(host, 'background.human.decline')).toHaveLength(1);
    expect(host.store.all('outbox')).toHaveLength(0);
    expect(host.store.all('approval')).toHaveLength(0);

    patchThread(host, seeded.thread.id, ownerBeforeChange);
    await host.service.command(command('background.human.request', {
      requestId: seeded.requestId, questionRevision: 2, responseSchema: SCHEMA, requiredAction: 'answer', workId: seeded.work.workId,
    }, seeded.thread.id));
    await page.getByRole('button', { name: 'Refresh', exact: true }).click();
    await expect(owned.locator('.background-human')).toContainText('revision 2');
    const current = owned.getByLabel('Answer');
    await expect(current).toHaveValue('');
    await current.fill(`current answer after ${dimension.name} restore`);
    await owned.getByRole('button', { name: RESPOND_NAME, exact: true }).click();
    await expect.poll(() => humanCommands(host, 'background.human.respond').length).toBe(2);
    const outbox = host.store.all<{ content: string }>('outbox');
    expect(outbox).toHaveLength(1);
    expect(outbox[0]!.content).toContain(`current answer after ${dimension.name} restore`);
    expect(outbox[0]!.content).not.toContain(`draft before ${dimension.name} change`);
    expect(host.store.all('approval')).toHaveLength(0);
  });
}


test('actual App exposes empty and unavailable-intake states before work exists', async ({ page, host }) => {
  await host.service.command(command('thread.create', { title: 'M10 human handoff' }));
  await openBackgroundWork(page);
  await expect(page.locator('.background-empty')).toContainText('No background work yet');
  await expect(page.locator('.background-intake')).toContainText('Intake is unavailable');
  await expect(page.locator('.background-card')).toHaveCount(0);
});

test('actual App keeps offline failure distinct and retries to success', async ({ page, host }) => {
  test.setTimeout(75_000);
  const seeded = await seedHumanStep(host);
  let failing = true;
  let attempts = 0;
  await page.route(/\/api\/background(\?.*)?$/, async route => {
    attempts++;
    if (failing) { await route.fulfill({ status: 503, body: 'offline' }); return; }
    await route.continue();
  });
  await openBackgroundWork(page);
  await page.getByRole('button', { name: 'Refresh', exact: true }).click();
  const alert = page.locator('.background-work [role="alert"]').first();
  await expect(alert).toBeVisible();
  await expect(page.locator('.background-empty')).toHaveCount(0);

  const retry = alert.getByRole('button', { name: 'Retry', exact: true });
  const beforeRetry = attempts;
  await retry.focus();
  await retry.click();
  await expect.poll(() => attempts).toBeGreaterThan(beforeRetry);
  await expect(alert).toBeVisible();
  await expect(retry).toBeFocused();

  failing = false;
  await retry.click({ timeout: 2_000 }).catch(() => {});
  await expect(card(page, seeded.work.workId)).toBeVisible();
  await page.unroute(/\/api\/background(\?.*)?$/);
});

test('actual App cancel settles live human work without approval or follow-up', async ({ page, host }) => {
  const seeded = await seedHumanStep(host);
  await openBackgroundWork(page);
  const owned = card(page, seeded.work.workId);
  await owned.getByRole('button', { name: 'Cancel' }).focus();
  await page.keyboard.press('Enter');
  await expect(owned.locator('.background-outcome')).toHaveText('Cancelled');
  expect(humanCommands(host, 'background.work.cancel')).toHaveLength(1);
  expect(host.store.all('outbox')).toHaveLength(0);
  expect(host.store.all('approval')).toHaveLength(0);
  await expect.poll(() => page.evaluate(() => document.activeElement?.closest('.background-card')?.getAttribute('data-work-id'))).toBe(seeded.work.workId);
});
test('actual App keeps focus identity across schedule pause and output disclosure controls', async ({ page, host }) => {
  const seeded = await seedHumanStep(host);
  const registered = await host.service.command(command('background.wakeup.register', {
    taskId: seeded.work.workId,
    trigger: { kind: 'AT_UTC', dueAtMs: Date.now() + 24 * 60 * 60 * 1000 },
  }, seeded.thread.id));
  const wakeupId = (registered.result as { wakeupId: string }).wakeupId;
  await openBackgroundWork(page);

  const row = page.locator(`.background-schedule[data-wakeup-id="${wakeupId}"]`);
  await expect(row).toBeVisible();
  await row.getByRole('button', { name: /^Pause schedule: One-shot at .+, next .+$/ }).focus();
  await page.keyboard.press('Enter');
  await expect(row).toContainText('Paused');
  await expect.poll(() => page.evaluate(() => document.activeElement?.closest('.background-schedule')?.getAttribute('data-wakeup-id'))).toBe(wakeupId);

  const owned = card(page, seeded.work.workId);
  const outputButton = owned.getByRole('button', { name: 'Output for Blocked host step', exact: true });
  await outputButton.focus();
  await page.keyboard.press('Enter');
  await expect(owned.locator('.background-output')).toBeVisible();
  await expect(outputButton).toHaveAttribute('aria-expanded', 'true');
  await expect(outputButton).toBeFocused();
});


test('actual App dismissal neither submits nor approves human work', async ({ page, host }) => {
  const seeded = await seedHumanStep(host);
  await openBackgroundWork(page);
  const owned = card(page, seeded.work.workId);
  await owned.getByLabel('Answer').fill('draft dismissed before answer');
  await page.getByRole('button', { name: 'Area actions', exact: true }).first().click();
  await page.getByRole('menuitem', { name: 'Park current view', exact: true }).click();
  await expect(page.getByRole('tab', { name: 'Background work', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Area actions', exact: true }).first().click();
  await page.getByRole('menuitem', { name: 'Recover: Background work', exact: true }).click();
  await expect(card(page, seeded.work.workId).locator('.background-state').first()).toHaveText('Waiting for you');
  expect(humanCommands(host, 'background.human.respond')).toHaveLength(0);
  expect(host.store.all('outbox')).toHaveLength(0);
  expect(host.store.all('approval')).toHaveLength(0);
});

test('actual App keeps a same-owner same-revision draft across refresh', async ({ page, host }) => {
  const seeded = await seedHumanStep(host);
  await openBackgroundWork(page);
  const owned = card(page, seeded.work.workId);
  const answer = owned.getByLabel('Answer');
  await answer.fill('retain this exact draft');
  await page.getByRole('button', { name: 'Refresh', exact: true }).click();
  await expect(answer).toHaveValue('retain this exact draft');
  expect(humanCommands(host, 'background.human.respond')).toHaveLength(0);
});

test('actual App exposes a stale response error and recovery without completing work', async ({ page, host }) => {
  const seeded = await seedHumanStep(host);
  let blockRefresh = false;
  await page.route(/\/api\/background(\?.*)?$/, async route => {
    if (blockRefresh) { await route.fulfill({ status: 503, body: 'refresh blocked' }); return; }
    await route.continue();
  });
  await openBackgroundWork(page);
  const owned = card(page, seeded.work.workId);
  await owned.getByLabel('Answer').fill('late answer');
  blockRefresh = true;
  await host.service.command(command('background.human.request', {
    requestId: seeded.requestId, questionRevision: 2, responseSchema: SCHEMA, requiredAction: 'answer', workId: seeded.work.workId,
  }, seeded.thread.id));
  const respond = owned.getByRole('button', { name: RESPOND_NAME, exact: true });
  await respond.focus();
  await page.keyboard.press('Enter');
  await expect(owned.locator('.error-text')).toContainText('no longer pending');
  await expect(owned.locator('.background-state').first()).toHaveText('Waiting for you');
  await expect.poll(() => page.evaluate(() => document.activeElement?.closest('.background-card')?.getAttribute('data-work-id'))).toBe(seeded.work.workId);
  expect(host.store.all('outbox')).toHaveLength(0);
  expect(humanCommands(host, 'background.human.respond')).toHaveLength(1);

  blockRefresh = false;
  await page.getByRole('button', { name: 'Refresh', exact: true }).click();
  await expect(owned.locator('.background-human')).toContainText('revision 2');
  const answer = owned.getByLabel('Answer');
  await expect(answer).toHaveValue('');
  await answer.fill('current revision answer');
  await owned.getByRole('button', { name: RESPOND_NAME, exact: true }).click();
  await expect.poll(() => humanCommands(host, 'background.human.respond').length).toBe(2);
  expect(host.store.all('outbox')).toHaveLength(1);
  expect(host.store.all<{ content: string }>('outbox')[0]!.content).toContain('current revision answer');
  expect(host.store.all<{ content: string }>('outbox')[0]!.content).not.toContain('late answer');
});

test('actual host rejects a foreign-thread response without resuming owned work', async ({ page, host }) => {
  const seeded = await seedHumanStep(host);
  const foreign = (await host.service.command(command('thread.create', { title: 'Foreign response attempt' }))).result as Thread;
  await openBackgroundWork(page);
  let denied: unknown = null;
  try {
    await host.service.command(command('background.human.respond', { requestId: seeded.requestId, revision: 1, response: { answer: 'foreign answer' } }, foreign.id));
  } catch (error) { denied = error; }
  expect(denied).toMatchObject({ code: 'CAPABILITY_DENIED' });
  expect(host.store.all('outbox')).toHaveLength(0);
  const owned = card(page, seeded.work.workId);
  await expect(owned.locator('.background-state').first()).toHaveText('Waiting for you');
  await expect(owned.getByLabel('Answer')).toHaveValue('');
});

test('malformed background drawer and output responses fail closed', async ({ page, host }) => {
  const seeded = await seedHumanStep(host);
  let corruptView = true;
  await page.route('**/api/background', route => corruptView
    ? route.fulfill({ json: { sequence: 0, works: [], foreignEvidence: true } })
    : route.continue());
  await page.route('**/api/background/work/*/output*', route => route.fulfill({
    json: { workId: seeded.work.workId, output: 'forged-output', start: 0, cursor: 0, exited: false, exitCode: null, truncated: false, foreignEvidence: true },
  }));
  const surface = await openBackgroundWork(page);
  await expect(surface.getByRole('alert')).toContainText('The host returned an unexpected response.');
  await expect(card(page, seeded.work.workId)).toHaveCount(0);

  corruptView = false;
  // A host refresh can clear the error and its Retry button as soon as the fixture recovers.
  await surface.getByRole('button', { name: 'Refresh', exact: true }).click();
  const owned = card(page, seeded.work.workId);
  await expect(owned).toBeVisible();
  await owned.getByRole('button', { name: `Output for ${seeded.work.title}`, exact: true }).click();
  await expect(owned.getByRole('alert')).toContainText('The host returned an unexpected response.');
  await expect(owned).not.toContainText('forged-output');
});

test('desktop background work refreshes after registering workspace notifications', async ({ page, host }) => {
  const seeded = await seedHumanStep(host);
  const updatedTitle = 'Updated before workspace subscription';
  let firstSnapshot = true;
  await page.route('**/api/background', async route => {
    if (!firstSnapshot) return route.continue();
    firstSnapshot = false;
    const response = await route.fetch();
    await page.evaluate(() => {
      // Exercise the drawer's native notification branch after the shared
      // browser host fixture has booted.
      Object.assign(window, { harnessDesktop: { onWorkspaceChanged: () => () => {} } });
    });
    // Simulate a durable change between reading the initial snapshot and
    // installing the desktop invalidation listener. It sends no replay.
    host.store.internal('fixture.background-subscription-gap', seeded.thread.id, () => {
      const work = host.service.backgroundWork.work(seeded.work.workId);
      host.store.put('backgroundWork', work.workId, seeded.thread.id, { ...work, title: updatedTitle });
    });
    await route.fulfill({ response });
  });

  await openBackgroundWork(page);
  await expect(card(page, seeded.work.workId)).toContainText(updatedTitle);
});

test('actual host denies unauthenticated and forged-CSRF human commands before service admission', async ({ page, host }) => {
  const seeded = await seedHumanStep(host);
  await openBackgroundWork(page);
  const body = { id: randomUUID(), type: 'background.human.respond', payload: { requestId: seeded.requestId, revision: 1, response: { answer: 'forged answer' } }, threadId: seeded.thread.id };

  const unauthenticated = await fetch(`${HOST_URL}/api/commands`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  expect(unauthenticated.status).toBe(401);

  const forgedStatus = await page.evaluate(async command => {
    await fetch('/api/bootstrap', { headers: new URLSearchParams(location.hash.slice(1)).get('launch') ? { 'x-harness-launch': new URLSearchParams(location.hash.slice(1)).get('launch')! } : undefined });
    const response = await fetch('/api/commands', { method: 'POST', headers: { 'content-type': 'application/json', 'x-harness-csrf': 'forged-csrf' }, body: JSON.stringify(command) });
    return response.status;
  }, body);
  expect(forgedStatus).toBe(403);
  expect(humanCommands(host, 'background.human.respond')).toHaveLength(0);
  expect(host.store.all('outbox')).toHaveLength(0);
  expect(host.store.all('approval')).toHaveLength(0);
  await expect(card(page, seeded.work.workId).locator('.background-state').first()).toHaveText('Waiting for you');
});

test('actual host rejects unknown, malformed and plaintext-credential human responses', async ({ host }) => {
  const seeded = await seedHumanStep(host);
  const attempt = async (requestId: string, response: unknown, threadId = seeded.thread.id) => {
    try {
      await host.service.command(command('background.human.respond', { requestId, revision: 1, response }, threadId));
      return null;
    } catch (error) { return error; }
  };
  expect(await attempt(`missing-${randomUUID()}`, { answer: 'missing' })).toMatchObject({ code: 'NOT_FOUND' });
  expect(await attempt(seeded.requestId, {})).toMatchObject({ code: 'INVALID_INPUT' });

  const credential = await seedHumanStep(host, `cred-${randomUUID()}`, 'credential');
  expect(await attempt(credential.requestId, { answer: 'not a secret entry channel' }, credential.thread.id)).toMatchObject({ code: 'CREDENTIAL_SURFACE_REQUIRED' });
  expect(host.store.all('outbox')).toHaveLength(0);
  expect(host.store.all('approval')).toHaveLength(0);
});

test('actual host preserves replay identity and rejects a changed replay', async ({ host }) => {
  const seeded = await seedHumanStep(host);
  const accepted = await host.service.command(command('background.human.respond', { requestId: seeded.requestId, revision: 1, response: { answer: 'one accepted answer' } }, seeded.thread.id));
  const replay = await host.service.command(command('background.human.respond', { requestId: seeded.requestId, revision: 1, response: { answer: 'one accepted answer' } }, seeded.thread.id));
  expect(replay.result).toMatchObject({ inputId: (accepted.result as { inputId: string }).inputId, replayed: true });
  let conflict: unknown = null;
  try {
    await host.service.command(command('background.human.respond', { requestId: seeded.requestId, revision: 1, response: { answer: 'changed answer' } }, seeded.thread.id));
  } catch (error) { conflict = error; }
  expect(conflict).toMatchObject({ code: 'CONFLICT' });
  expect(host.store.all('outbox')).toHaveLength(1);
  expect(host.store.all('humanAnswerReceipt')).toHaveLength(1);
});

test('actual App credential steps use the secure surface rather than plaintext entry', async ({ page, host }) => {
  const seeded = await seedHumanStep(host, `cred-${randomUUID()}`, 'credential');
  await openBackgroundWork(page);
  const human = card(page, seeded.work.workId).locator('.background-human');
  await expect(human).toContainText('secure credential surface');
  await expect(human.locator('input')).toHaveCount(0);
  await expect(human.getByRole('button', { name: RESPOND_NAME, exact: true })).toHaveCount(0);
});

test('actual App loading state is distinct before real host data arrives', async ({ page, host }) => {
  const seeded = await seedHumanStep(host);
  let release = () => {};
  const gate = new Promise<void>(resolve => { release = resolve; });
  let first = true;
  await page.route(/\/api\/background(\?.*)?$/, async route => {
    if (first) { first = false; await gate; }
    await route.continue();
  });
  await openBackgroundWork(page);
  await expect(page.getByText('Loading background work', { exact: false })).toBeVisible();
  await expect(card(page, seeded.work.workId)).toHaveCount(0);
  release();
  await expect(card(page, seeded.work.workId)).toBeVisible();
});
