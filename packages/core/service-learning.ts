import { randomUUID } from "node:crypto";
import { z } from "zod";
import { Store } from "../storage/store.ts";
import { HarnessError, type Message, type Operation, type RunContext, type Snapshot, type Thread } from "../contracts/index.ts";
import type { UiPreferences } from '../contracts/preferences.ts';
import type { LearningCoordinator, LearningJob } from './learning.ts';
import { learningReviewPrompt } from './learning-context.ts';
import { curateSkills, skillIndex } from './skills.ts';
import { modelProvider } from './accounts.ts';
import { isConnectionProviderId } from '../contracts/connections.ts';
import { storedExecutionArchiveMarker, storedExecutionOperation, storedExecutionThread } from './execution-context-state.ts';
import { checkedDurableState, parseDurableStateJson } from '../storage/durable-rows.ts';

const now = () => new Date().toISOString();

/** Cross-domain members of `Service` the learning coordinator calls back into. */
export interface ServiceLearningHost {
	readonly store: Store;
	readonly learning: LearningCoordinator;
	readonly learningCalls: Map<string, number>;
	isClosed(): boolean;
	reviewing(): boolean;
	preferences(): UiPreferences;
	lastActivity(): number;
	markActivity(stamp: number): void;
	learningSupported(): boolean;
	hasGate(threadId: string): boolean;
	source(): { library: { command(command: unknown): Promise<unknown> } } | undefined;
	background(promise: Promise<unknown>): void;
}

function admissionThreads(store: Store): Thread[] {
	const rows = store.db.prepare('SELECT id FROM entities WHERE kind=? ORDER BY rowid').all('thread') as { id: string }[];
	return rows.flatMap(row => {
		const thread = storedExecutionThread(store, row.id);
		return thread ? [thread] : [];
	});
}

function invalidLearningAdmissionState(): never {
	throw new HarnessError('MEMORY_ADMISSION_STORE_INVALID', 'Durable learning admission state is invalid.');
}
const admissionMessageSchema = z.looseObject({
	id: z.string().min(1), threadId: z.string().min(1), role: z.enum(['user', 'assistant', 'activity']), runId: z.string().nullable().optional(),
});
function admissionMessages(store: Store, threadId: string): Message[] {
	const rows = store.db.prepare('SELECT id, thread_id AS threadId, body FROM entities WHERE kind=? AND thread_id=? ORDER BY rowid').all('message', threadId) as { id: string; threadId: string | null; body: string }[];
	return rows.map(row => {
		let value: unknown;
		try { value = JSON.parse(row.body); }
		catch { invalidLearningAdmissionState(); }
		const parsed = admissionMessageSchema.safeParse(value);
		if (!parsed.success) invalidLearningAdmissionState();
		const message = parsed.data as unknown as Message;
		if (message.id !== row.id || message.threadId !== threadId || row.threadId !== threadId) invalidLearningAdmissionState();
		return message;
	});
}

function admissionOperations(store: Store, threadId: string): Operation[] {
	const rows = store.db.prepare('SELECT id FROM entities WHERE kind=? AND thread_id=? ORDER BY rowid').all('operation', threadId) as { id: string }[];
	return rows.map(row => {
		const operation = storedExecutionOperation(store, row.id);
		if (!operation || operation.threadId !== threadId) throw new HarnessError('EXECUTION_CONTEXT_STORE_INVALID', 'Durable execution context state is invalid.');
		return operation;
	});
}

function invalidOutbox(): never {
	throw new HarnessError('MEMORY_AUXILIARY_STORE_INVALID', 'Durable learning outbox state is invalid.');
}
const admissionOutboxSchema = z.looseObject({ id: z.string().min(1), threadId: z.string().min(1), status: z.string() });
function admissionOutboxes(store: Store, threadId: string): { status: string }[] {
	const rows = store.db.prepare('SELECT id, thread_id AS threadId, body FROM entities WHERE kind=? AND thread_id=?').all('outbox', threadId) as { id: string; threadId: string | null; body: string }[];
	return rows.map(row => {
		const input = checkedDurableState(admissionOutboxSchema, parseDurableStateJson(row.body, invalidOutbox), invalidOutbox);
		if (input.id !== row.id || input.threadId !== threadId || row.threadId !== threadId) invalidOutbox();
		return { status: input.status };
	});
}

export class ServiceLearning {
	constructor(private readonly host: ServiceLearningHost) { }

	async reviewAfter(ctx: RunContext): Promise<boolean> {
		// Let an already queued foreground command enter model discovery before
		// claiming the reviewer. Admission rechecks ownership after this yield.
		await Promise.resolve();
		const store = this.host.store, host = this.host;
		if (host.source()) return false;
		if (host.isClosed() || !host.learningSupported() || host.learning.busy) return false;
		const thread = storedExecutionThread(store, ctx.threadId), preferences = host.preferences();
		if (!thread || thread.sideParentId || thread.mode === 'plan' || thread.epoch !== ctx.epoch || thread.runId || !thread.modelId || !isConnectionProviderId(modelProvider(thread.modelId)) || !['ready', 'completed'].includes(thread.status) || storedExecutionArchiveMarker(store, thread.id) || admissionThreads(store).some(item => item.runId) || host.hasGate(thread.id) || admissionOutboxes(store, thread.id).some(input => input.status !== 'handled') || admissionOperations(store, thread.id).some(op => ['prepared', 'running', 'unknown'].includes(op.status)) || !preferences.learningEnabled || !preferences.learningInterval || (host.learningCalls.get(thread.id) ?? 0) < preferences.learningInterval) return false;
		if (!admissionMessages(store, thread.id).some(message => message.role === 'assistant' && message.runId === ctx.runId)) return false;
		const job: LearningJob = { source: { ...ctx }, modelId: thread.modelId, accountId: thread.accountId ?? null, thinkingLevel: thread.thinkingLevel, prompt: learningReviewPrompt(store, thread, ctx, skillIndex(store)) };
		host.learningCalls.set(thread.id, 0);
		store.internal('learning.started', thread.id, () => { const old = store.get<Snapshot['learning']>('learningStatus', 'global'); store.put('learningStatus', 'global', null, { ...old, supported: true, status: 'reviewing', lastReview: { sourceThreadId: thread.id, sourceRunId: ctx.runId, modelId: job.modelId, accountId: job.accountId, status: 'reviewing', startedAt: now(), toolCalls: 0, inputBytes: Buffer.byteLength(job.prompt), appliedChanges: 0 } }); });
		return host.learning.start(job);
	}

	curateIdle(): void {
		const preferences = this.host.preferences(), stamp = Date.now(), store = this.host.store, host = this.host;
		if (!preferences.skillCurator || host.reviewing() || stamp - host.lastActivity() < 2 * 60 * 60 * 1000) return;
		let threads: Thread[];
		try { threads = admissionThreads(store); }
		catch (error) {
			if (error instanceof HarnessError && error.code === 'EXECUTION_CONTEXT_STORE_INVALID') return;
			throw error;
		}
		if (threads.some(thread => thread.runId)) return;
		const old = store.get<{ lastCuratedAt?: string }>('learningStatus', 'global');
		if (old?.lastCuratedAt && stamp - Date.parse(old.lastCuratedAt) < 7 * 24 * 60 * 60 * 1000) return;
		const source = host.source();
		if (source) { host.markActivity(stamp); host.background(source.library.command({ id: randomUUID(), type: 'learning.curate', payload: {} })); return; }
		store.internal('learning.curated', null, () => { if (old?.lastCuratedAt) curateSkills(store); store.put('learningStatus', 'global', null, { ...old, supported: host.learningSupported(), status: 'idle', lastReview: store.get<Snapshot['learning']>('learningStatus', 'global')?.lastReview ?? null, lastCuratedAt: now() }); });
	}
}
