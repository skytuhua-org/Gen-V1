import type { SettingsManager, ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { ModelPurpose } from "../runtime/model-only.ts";
import { createHostResourceLoader, type HostToolCapabilities } from "./tool-definitions.ts";
import type { PiCheckpointOptions } from "./memory-checkpoint.ts";
import type { PiSdk } from "./sdk.ts";

const deferredReads = new Set(["repository_map", "repository_status", "repository_log", "database_inspect", "pdf_inspect"]);
const candidateDeferred = new Set(["database_prepare", "pdf_prepare", "ui_create_widget"]);

export function piToolExposure(name: string, candidate = false): "direct" | "deferred" {
  return deferredReads.has(name) || (candidate && candidateDeferred.has(name)) ? "deferred" : "direct";
}

export function applyPiToolExposure(tools: readonly ToolDefinition[], candidate = false): ToolDefinition[] {
  return tools.map(tool => piToolExposure(tool.name, candidate) === "deferred" ? { ...tool, exposure: "deferred" as const } : tool);
}

export function initialPiToolNames(tools: readonly ToolDefinition[], progressive: boolean): string[] {
  return progressive
    ? ["tool_search", ...tools.filter(tool => tool.exposure !== "deferred").map(tool => tool.name)]
    : tools.map(tool => tool.name);
}

/** `noTools:"builtin"` keeps every host tool registered while deferred exposure
 * controls its initial declaration; the additive tool_search modifier avoids an
 * exact allowlist, which would unregister undeclared host tools. */
export function progressivePiToolOptions() {
  return { noTools: "builtin" as const, tools: ["+tool_search"] };
}

/** Pi loads tool_search through its extension runtime. Reuse the ordinary host
 * prompt projection exactly, while disabling all ambient user/project resources. */
export async function createProgressiveHostResourceLoader(
  sdk: PiSdk,
  cwd: string,
  agentDir: string,
  settingsManager: SettingsManager,
  memory?: string,
  modelOnly = false,
  purpose?: ModelPurpose,
  checkpoint?: PiCheckpointOptions,
  personal?: { text: string; digest: string },
  profile: HostToolCapabilities['profile'] = 'full',
) {
  const base = createHostResourceLoader(sdk, memory, modelOnly, purpose, checkpoint, personal, profile);
  const loader = new sdk.DefaultResourceLoader({
    cwd, agentDir, settingsManager,
    extensionFactories: [sdk.createToolSearchExtension()],
    noExtensions: true, noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true,
    systemPrompt: base.getSystemPrompt(),
    appendSystemPrompt: base.getAppendSystemPrompt(),
    extensionsOverride: result => ({ ...result, extensions: [...result.extensions, ...base.getExtensions().extensions] }),
  });
  await loader.reload();
  return loader;
}
