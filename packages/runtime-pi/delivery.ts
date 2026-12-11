import type { AgentSession } from "@earendil-works/pi-coding-agent";
import { isDeepStrictEqual } from "node:util";
import type { StartRun } from "../contracts/index.ts";
import { encodeInput } from "./input-envelope.ts";

type StageProjection = (wire: string) => () => void;

/** Preflight acknowledges scheduling only. history() is the durable-delivery authority. */
export function dispatchInput(session: Pick<AgentSession, "prompt">, input: StartRun, onFailure: (error: unknown) => void, stage?: StageProjection): Promise<void> {
  return new Promise((resolve, reject) => {
    let accepted = false;
    const wire = encodeInput(input);
    const discard = stage?.(wire);
    const fail = (error: unknown) => {
      discard?.();
      if (accepted) onFailure(error); else reject(error);
    };
    try {
      void session.prompt(wire, {
        expandPromptTemplates: false, streamingBehavior: "followUp", source: "rpc",
        preflightResult(disposition) {
          if (disposition === "handled") { fail(new Error("Pi unexpectedly consumed the application input.")); return; }
          accepted = true; resolve();
        },
      }).then(() => {
        if (!accepted) fail(new Error("Pi did not accept the application input."));
      }, fail);
    } catch (error) {
      fail(error);
    }
  });
}

type Transform = NonNullable<AgentSession["agent"]["transformContext"]>;
type AgentMessage = Parameters<Transform>[0][number];
type UserMessage = Extract<AgentMessage, { role: "user" }>;

function leadingText(message: UserMessage): string | undefined {
  if (typeof message.content === "string") return message.content;
  const leading = message.content?.[0];
  return leading?.type === "text" ? leading.text : undefined;
}

function projectedSemantic(wire: string, rawPrompt: boolean): string {
  // This delimiter comes from encodeInput's exact admitted wire.
  const semantic = wire.slice(wire.indexOf("\n") + 1);
  if (!rawPrompt) return semantic;
  try {
    const parsed = JSON.parse(semantic) as { prompt?: unknown; resources?: unknown };
    if (typeof parsed?.prompt === "string" && Array.isArray(parsed.resources) && !parsed.resources.length) return parsed.prompt;
  } catch { /* Malformed input cannot occur in an admitted wire; retain the exact semantic body. */ }
  return semantic;
}

/** Project only new messages that entered from this worker's exact staged wire.
 * The original objects remain the SDK/history authority; imported context and
 * the separately serialized native summarization lane keep their existing form. */
export function installInputProjection(session: AgentSession, current: () => boolean, rawPrompt = false) {
  const staged = new Map<string, symbol>();
  const owned = new WeakMap<AgentMessage, { wire: string; semantic: string }>();
  const agent = session.agent;
  const originalTransform = agent.transformContext;
  agent.transformContext = async (messages, signal) => {
    const transformed = originalTransform ? await originalTransform.call(agent, messages, signal) : messages;
    if (!current() || signal?.aborted || transformed.length !== messages.length) return transformed;
    return transformed.map((message, index) => {
      const source = messages[index];
      const admission = owned.get(source);
      // The SDK's previous transform clones its outputs. Check the exact
      // canonical input object and equivalent projected counterpart together.
      if (!admission || source.role !== "user" || message.role !== "user" ||
          leadingText(source) !== admission.wire || !isDeepStrictEqual(source, message)) return message;
      const content = typeof message.content === "string" ? admission.semantic : message.content.map((block, index) =>
        index === 0 && block.type === "text" ? { ...block, text: admission.semantic } : block);
      return { ...message, content };
    });
  };
  return {
    stage(wire: string) {
      const ticket = Symbol();
      staged.set(wire, ticket);
      return () => { if (staged.get(wire) === ticket) staged.delete(wire); };
    },
    clearPending() { staged.clear(); },
    observe(message: AgentMessage) {
      if (!current() || message.role !== "user") return;
      const wire = leadingText(message);
      if (wire === undefined || !staged.delete(wire)) return;
      owned.set(message, { wire, semantic: projectedSemantic(wire, rawPrompt) });
    },
  };
}
