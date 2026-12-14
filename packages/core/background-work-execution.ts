import type { ApprovedLaunch, ExecutionBackend } from "./execution-policy.ts";
import type { LaunchedProcess } from "./project-verification.ts";
import type { RootIdentity } from "./project-trust.ts";
import type { ServiceJobMetadataV1 } from "./background-work-state.ts";

export interface OwnedCommandSpec {
  executable: string; argv: string[]; cwd: string; environment?: Record<string, string>;
  /** Optional backend-owned bounded teardown plan run once after the primary
   * process closes, before the worker writes its terminal receipt. The whole
   * object is part of the immutable service spec digest. */
  teardown?: { executable: string; argv: string[]; cwd: string; environment?: Record<string, string>; timeoutMs?: number };
}
type ObservedBackend = ExecutionBackend & {
  launchObserved?: (request: ApprovedLaunch & {
    environment: Readonly<Record<string, string>>; timeoutMs: number; rootIdentities: readonly RootIdentity[];
    executableIdentity: { dev: string; ino: string }; signal: AbortSignal; assertCurrent: () => void;
  }) => Promise<LaunchedProcess>;
  /** A backend-approved durable service execution plan. Without this exact
   * preparation the supervisor must never run the admitted payload directly:
   * Task Scheduler custody alone is not filesystem/network confinement. */
  prepareServiceLaunch?: (request: ApprovedLaunch & {
    workId: string; environment: Readonly<Record<string, string>>; timeoutMs: number; assertCurrent: () => void;
  }) => Promise<OwnedCommandSpec>;
};
export type ExecutionGateDecision = { allowed: true; launch: ApprovedLaunch; backend: ObservedBackend } | { allowed: false; reason: string };

export interface ServiceSupervisorAdapter {
  readonly proven: boolean;
  launch(input: {
    workId: string; spec: OwnedCommandSpec; deadlineMs: number;
    /** Persisted before external publication; throwing aborts registration. */
    onJobRegistered?: (job: ServiceJobMetadataV1) => void;
    /** Revalidated immediately before publication/start boundaries. */
    assertCurrent?: () => void;
  }): Promise<{ job: ServiceJobMetadataV1; process: LaunchedProcess }>;
  reconnect(job: ServiceJobMetadataV1): Promise<LaunchedProcess | null>;
  /** Remove the terminal service registration when the adapter can prove it owns it. */
  unregister?(job: ServiceJobMetadataV1): Promise<boolean>;
}

