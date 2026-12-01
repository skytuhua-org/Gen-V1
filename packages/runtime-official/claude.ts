import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import type { AccountInfo, Options, Query, SDKPartialAssistantMessage, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { HarnessError } from '../contracts/index.ts';
import type { AttemptUsageInputV1 } from '../contracts/token-efficiency.ts';
import { hostSystemPrompt } from '../runtime-pi/tool-definitions.ts';
import { officialRuntimeCommand, officialRuntimeEnvironment } from './environment.ts';
import { asyncQueue, bounded, finite, textContent, type DriverContext, type OfficialDriver } from './internal.ts';
import { reconstructClaudeInput, reconstructClaudeUserInput, saveManifest } from './manifest.ts';
import {modelOnlySystemPrompt} from '../runtime/model-only.ts';
import { bindOfficialIdentity, claudeIdentity } from './account-identity.ts';

export type ClaudeSdk = Pick<typeof import('@anthropic-ai/claude-agent-sdk'), 'query'>;
export type ClaudeAttemptUsage = Pick<AttemptUsageInputV1,
  'attemptId' | 'phase' | 'attemptScope' | 'dispatch' | 'outcome' | 'source' | 'format' | 'raw' | 'measurementRef'> & { wireUuid: string };

type ClaudeStream = SDKPartialAssistantMessage['event'];
type UsageFields = NonNullable<Extract<ClaudeStream, { type: 'message_delta' }>['usage']>;

function rawClaudeUsage(usage: Partial<UsageFields> | undefined) {
  const counter = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? value : null;
  return {
    input: counter(usage?.input_tokens), output: counter(usage?.output_tokens),
    cacheRead: counter(usage?.cache_read_input_tokens), cacheWrite: counter(usage?.cache_creation_input_tokens),
    reasoning: counter(usage?.output_tokens_details?.thinking_tokens), reportedCost: null,
  };
}

/** SDK 0.3.316 forwards Messages SSE here. Result usage is main-loop turn
 * usage, and modelUsage / total_cost_usd are cumulative SDK estimates.
 * Neither result field, nor api_retry, identifies a physical attempt. */
function createClaudeUsageCapture(sink: (usage: ClaudeAttemptUsage) => void, phase: ClaudeAttemptUsage['phase']) {
  const responses = new Set<string>();
  let active: { responseId: string; evidence: ClaudeAttemptUsage; latest: ClaudeAttemptUsage['raw'] | null } | undefined;
  let ambiguous = false;
  const publish = (evidence: ClaudeAttemptUsage) => {
    try { sink({ ...evidence, raw: { ...evidence.raw } }); } catch { /* An observer must never interrupt the native run. */ }
  };
  return {
    reset() { active = undefined; ambiguous = false; },
    frame(event: ClaudeStream, wireUuid: string) {
      if (event.type === 'message_start') {
        const responseId = event.message?.id;
        if (ambiguous) return;
        if (active) {
          if (active.responseId !== responseId) { ambiguous = true; active = undefined; }
          return;
        }
        // Keep all IDs until closure so a replay cannot count twice. At the
        // bound, leave further usage unknown rather than evicting an ID.
        if (typeof responseId !== 'string' || !responseId || responseId.length > 200 || responses.has(responseId) || responses.size >= 1024) return;
        responses.add(responseId);
        const usage = event.message.usage;
        if (usage?.iterations?.length) return;
        const evidence: ClaudeAttemptUsage = {
          attemptId: randomUUID(), wireUuid, phase, attemptScope: 'physical_attempt', dispatch: 'dispatched',
          outcome: 'unknown', source: 'sdk_per_request', format: 'anthropic-messages',
          measurementRef: 'claude-agent-sdk@0.3.316:beta-messages-stream',
          raw: { ...rawClaudeUsage(usage), output: null, reasoning: null },
        };
        active = { responseId, evidence, latest: null };
        publish(evidence);
      } else if (active && active.evidence.wireUuid === wireUuid) {
        if (event.type === 'content_block_start' && event.content_block?.type === 'fallback') {
          // The pinned Messages SDK can relabel the response to the fallback
          // model. Its terminal counters cannot amend the original attempt.
          active = undefined; ambiguous = true;
        } else if (event.type === 'message_delta' && event.usage) {
          if (event.usage.iterations?.length) { active = undefined; ambiguous = true; return; }
          const latest = active.latest ?? active.evidence.raw;
          const update = rawClaudeUsage(event.usage);
          for (const key of ['input', 'output', 'cacheRead', 'cacheWrite', 'reasoning'] as const) {
            const before = latest[key], after = update[key];
            if (before !== null && after !== null && after < before) { active = undefined; ambiguous = true; return; }
            update[key] ??= before;
          }
          active.latest = update;
        } else if (event.type === 'message_stop') {
          // Anthropic's BetaMessageStream finalizes this response on stop,
          // independently of which optional usage counters were reported.
          publish({ ...active.evidence, outcome: 'completed', raw: active.latest ?? active.evidence.raw });
          active = undefined;
        }
      }
    },
  };
}

/** AccountInfo is metadata only. A new official process supplies it before every send. */
export function assertClaudeSubscription(account: AccountInfo): void {
  const plan = account.subscriptionType?.toLowerCase().replace(/^claude\s+/, '');
  if (account.apiProvider !== 'firstParty' || (account.apiKeySource && account.apiKeySource !== 'none') || (account.tokenSource && account.tokenSource !== 'claude.ai') || !plan || !['pro', 'max', 'ultra', 'team', 'enterprise'].includes(plan)) {
    throw new HarnessError('OFFICIAL_SUBSCRIPTION_REQUIRED', 'This connection requires your own Claude subscription signed in directly through the official Claude Code CLI. API-key, third-party, and unknown authentication contexts are not accepted here.');
  }
}

function claudeConnectionFailure(): HarnessError {
  return new HarnessError('OFFICIAL_PROCESS_IO_FAILED', 'The native Claude connection closed unexpectedly. Reconnect the provider and refresh models.');
}

export async function openClaude(context: DriverContext, sdk: ClaudeSdk, modelId?: string, onAttemptUsage?: (usage: ClaudeAttemptUsage) => void): Promise<OfficialDriver> {
  const resuming = !!context.manifest.value.sessionId;
  if (!resuming) { context.manifest.value.sessionId = randomUUID(); await saveManifest(context.manifest); }
  if (!context.current()) throw new HarnessError('OFFICIAL_RUN_ABORTED', 'Official run authority was revoked.');
  const input = asyncQueue<SDKUserMessage>();
  const registrationAbort = new AbortController();
  let query: Query;
  let closed = false;
  let closing: Promise<void> | undefined;
  let failed: HarnessError | undefined;
  let rejectDriverFailure!: (error: HarnessError) => void;
  const driverFailure = new Promise<never>((_, reject) => { rejectDriverFailure = reject; });
  // Native failures can arrive outside the startup waits.
  void driverFailure.catch(() => {});
  let turnIds: string[] = [];
  let messageId = randomUUID();
  let emittedText = false;
  const pending = new Set<string>();
  const usageCapture = onAttemptUsage && createClaudeUsageCapture(onAttemptUsage,
    context.purpose === 'prediction' ? 'prediction' : context.purpose === 'memory-extraction' ? 'memory' : context.purpose ? 'unknown' : 'foreground');
  let usageWireUuid: string | undefined;
  let compact: { boundary: boolean; resolve: () => void; reject: (error: Error) => void } | undefined;
  const allowed = new Set([...context.mcp.names].map(name => `mcp__host__${name}`));
  const authority = () => {
    // A failure recorded while current can itself trigger authority revocation.
    if (failed) throw failed;
    if (!context.current() || closed) throw new HarnessError('OFFICIAL_RUN_ABORTED', 'Official run authority was revoked.');
  };
  const fail = (error: HarnessError) => {
    if (closed || failed || !context.current()) return;
    failed = error;
    rejectDriverFailure(error); input.close(); compact?.reject(error); compact = undefined;
    // A throwing observer must still allow settlement and teardown.
    try { context.event('error', { message: error.message }); } catch { /* Reporting the failure must not throw inside the error path. */ }
    try { context.event('settled', { aborted: false }); } catch { /* Reporting settlement must not throw inside the error path. */ }
  };
  const permit = (name: string) => context.current() && !closed && !failed && allowed.has(name);
  const options: Options = {
    cwd: context.taskDir,
    env: officialRuntimeEnvironment(context.dataDir, 'claude-code'),
    pathToClaudeCodeExecutable: officialRuntimeCommand('claude-code').file,
    ...(resuming ? { resume: context.manifest.value.sessionId! } : { sessionId: context.manifest.value.sessionId! }),
    tools: [], settingSources: [], strictMcpConfig: true,
    skills: [], plugins: [], agents: {},
    systemPrompt: context.modelOnly?modelOnlySystemPrompt(context.purpose):hostSystemPrompt(context.memory),
    permissionMode: 'default', includePartialMessages: true,
    mcpServers: {},
    canUseTool: async (name, args) => permit(name) ? { behavior: 'allow', updatedInput: args } : { behavior: 'deny', message: 'Only current-run host MCP tools are permitted.' },
    hooks: { PreToolUse: [{ hooks: [async hook => ({ hookSpecificOutput: { hookEventName: 'PreToolUse' as const, permissionDecision: permit('tool_name' in hook ? String(hook.tool_name) : '') ? 'allow' as const : 'deny' as const, permissionDecisionReason: 'Host-only run authority.' } })] }] },
    spawnClaudeCodeProcess: options => {
      authority();
      // The pinned SDK serializes startup MCP options into argv. Only the
      // session control pipe may carry the bridge credentials.
      if (!options.args.includes('--strict-mcp-config') || options.args.some(arg => arg === '--mcp-config' || arg.startsWith('--mcp-config='))) {
        throw new HarnessError('OFFICIAL_MCP_CONFIG_REJECTED', 'Claude Code supplied unexpected MCP launch arguments.');
      }
      const child = spawn(options.command, options.args, { cwd: options.cwd, env: options.env, stdio: ['pipe', 'pipe', 'pipe'], detached: process.platform !== 'win32', windowsHide: true, signal: options.signal });
      const failIo = () => fail(claudeConnectionFailure());
      child.on('error', failIo);
      for (const stream of [child.stdin, child.stdout, child.stderr]) stream?.on('error', failIo);
      context.own(child);
      child.stderr?.resume();
      return child as ReturnType<NonNullable<Options['spawnClaudeCodeProcess']>>;
    },
  };
  try { query = sdk.query({ prompt: input, options }); }
  catch (error) { closed = true; input.close(); throw error; }
  const driver: OfficialDriver = {
    models: [],
    async submit(wire) {
      authority();
      // accountInfo() is cached by the SDK. This process was checked before
      // any input; the account lease prevents harness sign-in during its run.
      const receipt = context.manifest.value.inputs[wire.uuid];
      const projection = receipt?.claudeProjection;
      const projected = wire.claudeProjectionText;
      if (projection || projected !== undefined) {
        if (!context.modelOnly || !projection || projected === undefined || reconstructClaudeInput(projection, projected) !== wire.text ||
            JSON.stringify(receipt.inputIds) !== JSON.stringify(wire.inputIds)) {
          throw new HarnessError('OFFICIAL_PROTOCOL_INVALID', 'The Claude model transport input does not match its owned projection receipt.');
        }
      }
      pending.add(wire.uuid);
      input.push({ type: 'user', uuid: wire.uuid as `${string}-${string}-${string}-${string}-${string}`, parent_tool_use_id: null, client_composed: true, message: { role: 'user', content: projected ?? wire.text.replace(/@/g, '\\u0040') } });
    },
    async compact() {
      authority();
      const commands = await query.supportedCommands();
      authority();
      if (!commands.some(command => command.name === 'compact')) throw new HarnessError('OFFICIAL_COMPACTION_UNSUPPORTED', 'The official Claude Code session did not advertise /compact.');
      context.event('compaction.start', { reason: 'manual' });
      await bounded(new Promise<void>((resolve, reject) => {
        compact = { boundary: false, resolve, reject };
        input.push({ type: 'user', parent_tool_use_id: null, message: { role: 'user', content: '/compact' } });
      }), 180_000, 'Official Claude Code did not confirm compaction at a terminal boundary.');
    },
    close() {
      if (closing) return closing;
      closed = true; input.close();
      registrationAbort.abort(new HarnessError('OFFICIAL_RUN_ABORTED', 'Official run authority was revoked.'));
      compact?.reject(new HarnessError('OFFICIAL_RUN_ABORTED', 'Compaction was cancelled.')); compact = undefined;
      closing = Promise.resolve().then(async () => {
        await bounded(query.interrupt().catch(() => undefined), 1000, 'Official interrupt grace elapsed.').catch(() => {});
        query.close();
      });
      return closing;
    },
  };
  context.ready(driver);
  const processing = (async () => {
    try {
      for await (const message of query) {
        if (!context.current() || closed || failed) continue;
        const frame = message as {
          type?: string; subtype?: string; is_error?: boolean; isReplay?: boolean;
          uuid?: unknown; session_id?: unknown; parent_tool_use_id?: unknown; agent_id?: unknown; isSynthetic?: unknown;
          startup_failure_reason?: unknown; user_message_uuids?: unknown; user_message_uuid?: unknown; resume_reason?: unknown;
          queued_turn_count?: number; error?: unknown; result?: unknown;
          message?: { content?: unknown };
          event?: { type?: string; delta?: { type?: string; text?: unknown } };
          usage?: { input_tokens?: unknown; output_tokens?: unknown };
        };
        if (context.modelOnly && Array.isArray(frame.message?.content) && frame.message.content.some((block: { type?: unknown }) => block?.type === 'tool_use')) {
          fail(new HarnessError('MODEL_ONLY_TOOL_DENIED', 'The native model attempted to execute a tool.'));
          return;
        }
        if (frame.parent_tool_use_id) continue;
        if (frame.session_id && typeof frame.session_id === 'string') {
          const expected = context.manifest.value.sessionId;
          if (expected && frame.session_id !== expected) {
            fail(new HarnessError('OFFICIAL_SESSION_MISMATCH', 'Claude Code returned a different official session.'));
            return;
          }
          if (!expected) {
            if (!/^[A-Za-z0-9_-]{1,200}$/.test(frame.session_id)) {
              fail(new HarnessError('OFFICIAL_SESSION_MISMATCH', 'Claude Code returned an invalid official session identity.'));
              return;
            }
            context.manifest.value.sessionId = frame.session_id; context.event('session.identity');
          }
        }
        // Error-result single UUIDs also label failed delivery and are not receipts.
        const receivedUuids: string[] = frame.startup_failure_reason ? [] : Array.isArray(frame.user_message_uuids) ? frame.user_message_uuids.filter((id: unknown) => typeof id === 'string') : typeof frame.user_message_uuid === 'string' && (frame.type !== 'result' || (frame.subtype === 'success' && !frame.is_error)) ? [frame.user_message_uuid] : [];
        const ownedProjectedFrame = typeof frame.session_id === 'string' && frame.session_id === context.manifest.value.sessionId &&
          !frame.isReplay && !frame.agent_id && !frame.isSynthetic;
        // The SDK can stamp a single UUID on a synthetic API error or a
        // resumed reply. For streaming replies require the consumed-input list.
        const projectedTurnReceipt = ownedProjectedFrame && !frame.error && !frame.resume_reason &&
          (((frame.type === 'assistant' || frame.type === 'stream_event') && Array.isArray(frame.user_message_uuids)) ||
           (frame.type === 'result' && frame.subtype === 'success' && !frame.is_error));
        const uuids = receivedUuids.filter(uuid => !context.manifest.value.inputs[uuid]?.claudeProjection || (projectedTurnReceipt && pending.has(uuid)));
        if (uuids.length) {
          const candidate = usageCapture && uuids.length === 1 && (uuids[0] === usageWireUuid || pending.has(uuids[0]!)) ? uuids[0] : undefined;
          for (const uuid of uuids) { await context.observed(uuid); pending.delete(uuid); }
          turnIds = context.inputIds(uuids);
          if (usageCapture) {
            const next = candidate && turnIds.length ? candidate : undefined;
            if (next !== usageWireUuid) usageCapture.reset();
            usageWireUuid = next;
          }
        }
        if (usageCapture && !closed && !failed && context.current()) {
          if (message.type === 'result' || (message.type === 'system' && message.subtype === 'api_retry')
            || (message.type === 'assistant' && message.error)) usageCapture.reset();
          else if (usageWireUuid && !compact && message.type === 'stream_event' && message.parent_tool_use_id === null && message.event
            && frame.session_id === context.manifest.value.sessionId) {
            if (message.event.type === 'message_start' && !uuids.length && pending.size) {
              // An unstamped start with another input in flight cannot bind its
              // ID-less delta or stop to the earlier owned response.
              usageWireUuid = undefined;
              usageCapture.reset();
            } else usageCapture.frame(message.event, usageWireUuid);
          }
        }
        if (frame.type === 'user' && typeof frame.uuid === 'string' && !frame.isReplay) {
          const projection = context.manifest.value.inputs[frame.uuid]?.claudeProjection;
          if (!projection || (ownedProjectedFrame && pending.has(frame.uuid) && reconstructClaudeUserInput(projection, frame.message) !== null)) await context.observed(frame.uuid);
        }
        if (frame.type === 'stream_event' && frame.event?.type === 'content_block_delta' && frame.event.delta?.type === 'text_delta') context.event('assistant.delta', { messageId, delta: frame.event.delta.text });
        if (frame.type === 'assistant') {
          const content = frame.error ? '' : textContent(frame.message?.content);
          if (content) { context.event('assistant.message', { messageId, content, inputIds: [...turnIds] }); emittedText = true; messageId = randomUUID(); }
          if (frame.error) context.event('error', { message: 'Official Claude Code reported an assistant error.' });
        }
        if (frame.type === 'system' && frame.subtype === 'compact_boundary' && compact) compact.boundary = true;
        if (frame.type === 'result') {
          if (compact) {
            if (compact.boundary && frame.subtype === 'success' && !frame.is_error) { compact.resolve(); context.event('compaction.end', { reason: 'manual', aborted: false }); }
            else compact.reject(new HarnessError('OFFICIAL_COMPACTION_UNCONFIRMED', 'Claude Code did not confirm a compaction boundary and successful terminal result.'));
            compact = undefined;
          } else if (frame.subtype === 'success' && !frame.is_error && !emittedText && typeof frame.result === 'string' && frame.result) {
            context.event('assistant.message', { messageId, content: frame.result, inputIds: [...turnIds] });
          }
          if (frame.subtype !== 'success' || frame.is_error) context.event('error', { message: 'Official Claude Code ended the turn with an error. Persisted history will determine input delivery.' });
          // This optional snapshot cannot hold up terminal settlement.
          const usage = await bounded(Promise.resolve().then(() => query.getContextUsage({ detail: 'summary' })), 1000, 'Claude context usage was not available.').catch(() => undefined);
          if (closed || failed || !context.current()) continue;
          context.event('usage', { usage: { contextTokens: finite(usage?.totalTokens), contextWindow: finite(usage?.maxTokens), inputTokens: finite(frame.usage?.input_tokens), outputTokens: finite(frame.usage?.output_tokens), cost: null, sessionPercent: null, weeklyPercent: null, activity: pending.size || (frame.queued_turn_count ?? 0) > 0 ? 'running' : 'idle' } });
          messageId = randomUUID(); emittedText = false; turnIds = []; usageWireUuid = undefined;
          if ((frame.queued_turn_count === 0 || frame.subtype !== 'success' || !pending.size) && !((frame.queued_turn_count ?? 0) > 0)) context.event('settled', { aborted: false });
        }
      }
      fail(new HarnessError('OFFICIAL_PROCESS_IO_FAILED', 'Official Claude Code exited before a terminal result. Persisted history will determine input delivery.'));
    } catch {
      // SDK iterator failures can include native diagnostics after registration.
      fail(claudeConnectionFailure());
    }
  })();
  void processing;
  try {
    const [account, models] = await bounded(Promise.race([Promise.all([query.accountInfo(), query.supportedModels()]), driverFailure]), 30_000, 'Official Claude Code initialization timed out.');
    authority(); assertClaudeSubscription(account);
    await bindOfficialIdentity(context.dataDir, 'claude-code', claudeIdentity(account)); authority();
    driver.models = models.filter(model => typeof model.value === 'string' && model.value && !/[\s\u0000]/.test(model.value)).map(model => ({ id: `claude-code/${model.value}`, provider: 'claude-code', name: model.displayName, ...(model.supportedEffortLevels?.length ? { thinkingLevels: [...model.supportedEffortLevels] } : {}) }));
    if (modelId) {
      if (!driver.models.some(model => model.id === `claude-code/${modelId}`)) throw new HarnessError('OFFICIAL_MODEL_UNAVAILABLE', 'The selected Claude Code model is not advertised by the authenticated official runtime. Refresh models and select an available model.');
      await query.setModel(modelId); authority();
      if(context.thinkingLevel!==undefined){
        const selected=driver.models.find(model=>model.id===`claude-code/${modelId}`)!;
        if(context.thinkingLevel!==null&&!selected.thinkingLevels?.includes(context.thinkingLevel))throw new HarnessError('OFFICIAL_MODEL_UNAVAILABLE','The selected effort is not supported by this advertised Claude model.');
        await query.applyFlagSettings({effortLevel:context.thinkingLevel as Parameters<Query['applyFlagSettings']>[0]['effortLevel']});authority();
      }
    }
    if (!context.modelOnly) {
      try {
        const registration = query.setMcpServers({ host: { type: 'http', url: context.mcp.url, headers: context.mcp.headers } });
        const result = await bounded(Promise.race([registration, driverFailure]), 30_000, 'Claude MCP registration timed out.', registrationAbort.signal);
        if (!Array.isArray(result?.added) || result.added.length !== 1 || result.added[0] !== 'host' ||
            !Array.isArray(result.removed) || result.removed.length !== 0 ||
            !result.errors || typeof result.errors !== 'object' || Array.isArray(result.errors) || Object.keys(result.errors).length !== 0) {
          throw new Error('Unexpected Claude MCP registration result.');
        }
      } catch {
        authority();
        // Native registration diagnostics can echo its configuration.
        throw new HarnessError('OFFICIAL_MCP_CONFIG_REJECTED', 'Claude Code could not register the host MCP server.');
      }
      authority();
    }
    return driver;
  } catch (error) { await driver.close(); throw error; }
}
