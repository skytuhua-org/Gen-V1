import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import { createHostTools, loadDomainTools, PLANNING_CHILD_SYSTEM_PROMPT, SIDE_SYSTEM_PROMPT } from "../packages/runtime-pi/tool-definitions.ts";
import { applyPiToolExposure, createProgressiveHostResourceLoader, initialPiToolNames, piToolExposure, progressivePiToolOptions } from "../packages/runtime-pi/progressive-tools.ts";

const temporary: string[] = [];
async function temp() { const dir = await mkdtemp(join(tmpdir(), "harness-pi-progressive-")); temporary.push(dir); return dir; }
afterEach(async () => { await Promise.all(temporary.splice(0).map(dir => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }))); });

const schemaBytes = (tools: readonly Pick<ToolDefinition, "description" | "parameters">[]) =>
  tools.reduce((total, tool) => total + Buffer.byteLength(tool.description) + Buffer.byteLength(JSON.stringify(tool.parameters)), 0);

describe("Pi progressive tool exposure", () => {
  it("defers only conservative read schemas by default and candidate large narrow schemas when enabled", () => {
    expect(piToolExposure("repository_map")).toBe("deferred");
    expect(piToolExposure("repository_status")).toBe("deferred");
    expect(piToolExposure("repository_log")).toBe("deferred");
    expect(piToolExposure("database_inspect")).toBe("deferred");
    expect(piToolExposure("pdf_inspect")).toBe("deferred");
    expect(piToolExposure("repository_read")).toBe("direct");
    expect(piToolExposure("database_prepare")).toBe("direct");
    expect(piToolExposure("database_prepare", true)).toBe("deferred");
    expect(piToolExposure("pdf_prepare", true)).toBe("deferred");
    expect(piToolExposure("ui_create_widget", true)).toBe("deferred");
    expect(piToolExposure("ui_present", true)).toBe("direct");
  });

  it("keeps the default initial declaration set unchanged when progressive exposure is disabled", async () => {
    const tools = createHostTools(await loadDomainTools(), async () => null);
    expect(initialPiToolNames(tools, false)).toEqual(tools.map(tool => tool.name));
    expect(applyPiToolExposure(tools).filter(tool => tool.exposure === "deferred").map(tool => tool.name).sort()).toEqual(["database_inspect", "pdf_inspect", "repository_log", "repository_map", "repository_status"]);
  });

  it("registers native tool_search without ambient resources or built-in tools", async () => {
    const sdk = await import("@earendil-works/pi-coding-agent");
    const dir = await temp();
    const runtime = await sdk.ModelRuntime.create({ authPath: join(dir, "auth.json"), modelsPath: null, refreshOnCreate: false, allowModelNetwork: false });
    const model = runtime.getModels("openai")[0]!;
    const base = createHostTools(await loadDomainTools(), async () => null);
    const tools = applyPiToolExposure(base);
    const settingsManager = sdk.SettingsManager.inMemory({ cacheWarming: "off", retry: { enabled: false }, compaction: { enabled: false } });
    const resourceLoader = await createProgressiveHostResourceLoader(sdk, dir, dir, settingsManager, "private thread memory");
    const { session } = await sdk.createAgentSession({
      cwd: dir, agentDir: dir, modelRuntime: runtime, model,
      ...progressivePiToolOptions(), customTools: tools, resourceLoader,
      sessionManager: sdk.SessionManager.inMemory(dir), settingsManager,
    });
    try {
      expect(resourceLoader.getExtensions().errors).toEqual([]);
      expect(resourceLoader.getExtensions().extensions.flatMap(extension => [...extension.tools.keys()])).toEqual(["tool_search"]);
      expect(resourceLoader.getAgentsFiles().agentsFiles).toEqual([]);
      expect(resourceLoader.getSystemPrompt()).toContain("You are the assistant in Generative Harness");
      expect(resourceLoader.getAppendSystemPrompt().join("\n")).toContain("private thread memory");
      expect(session.getActiveToolNames()).toContain("tool_search");
      expect(session.getActiveToolNames()).toContain("task_finish");
      const activeNames = new Set(session.getActiveToolNames());
      const activeSchemaBytes = schemaBytes(session.getAllTools().filter(tool => activeNames.has(tool.name)));
      expect(activeSchemaBytes).toBe(27787);
      expect(schemaBytes(base) - activeSchemaBytes).toBe(1493);
      for (const name of ["repository_map", "repository_status", "repository_log", "database_inspect", "pdf_inspect"]) expect(session.getActiveToolNames()).not.toContain(name);
      expect(session.getCallableToolNames()).toContain("repository_map");
      for (const name of ["database_prepare", "pdf_prepare", "ui_create_widget"]) expect(session.getActiveToolNames()).toContain(name);
      expect(session.getActiveToolNames().some(name => ["read", "bash", "powershell", "write", "edit", "codemode"].includes(name))).toBe(false);
      expect(session.getCallableToolNames().some(name => ["read", "bash", "powershell", "write", "edit", "codemode"].includes(name))).toBe(false);
      const search = resourceLoader.getExtensions().extensions.flatMap(extension => [...extension.tools.values()]).find(tool => tool.definition.name === "tool_search")!.definition;
      const loaded = await search.execute("probe", { query: "repository map" }, undefined, undefined, {} as never);
      expect((loaded.details as { loaded: string[] }).loaded).toContain("repository_map");
      expect(session.getActiveToolNames()).toContain("repository_map");
    } finally { session.dispose(); }
  });

  it("propagates authority-matching profiles through the progressive resource loader", async () => {
    const sdk = await import("@earendil-works/pi-coding-agent");
    const dir = await temp();
    const settingsManager = sdk.SettingsManager.inMemory({ cacheWarming: "off", retry: { enabled: false }, compaction: { enabled: false } });
    const child = await createProgressiveHostResourceLoader(sdk, dir, dir, settingsManager, undefined, false, undefined, undefined, undefined, "planning_child");
    const side = await createProgressiveHostResourceLoader(sdk, dir, dir, settingsManager, undefined, false, undefined, undefined, undefined, "side");
    expect(child.getSystemPrompt()).toBe(PLANNING_CHILD_SYSTEM_PROMPT);
    expect(side.getSystemPrompt()).toBe(SIDE_SYSTEM_PROMPT);
  });

  it("leaves large narrow schemas direct in the conservative lane and defers them in the candidate lane", async () => {
    const base = createHostTools(await loadDomainTools(), async () => null);
    const conservative = applyPiToolExposure(base);
    const candidate = applyPiToolExposure(base, true);
    const initialConservative = new Set(initialPiToolNames(conservative, true));
    const initialCandidate = new Set(initialPiToolNames(candidate, true));
    expect(initialConservative).toContain("database_prepare");
    expect(initialConservative).toContain("pdf_prepare");
    expect(initialConservative).toContain("ui_create_widget");
    expect(initialCandidate).not.toContain("database_prepare");
    expect(initialCandidate).not.toContain("pdf_prepare");
    expect(initialCandidate).not.toContain("ui_create_widget");
    expect(schemaBytes(base) - schemaBytes(conservative.filter(tool => initialConservative.has(tool.name)))).toBe(2051);
    expect(schemaBytes(base) - schemaBytes(candidate.filter(tool => initialCandidate.has(tool.name)))).toBe(8869);
  });
});
