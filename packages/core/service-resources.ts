import { randomUUID } from "node:crypto";
import { basename, relative, sep } from "node:path";
import { z } from "zod";

import {
  HarnessError,
  type ApprovedWriteOrigin,
  type ArtifactRecord,
  type DataRecord,
  type ResourceGrant,
  type RunContext,
  type Thread,
  type UserStateRecord,
} from "../contracts/index.ts";
import type { Store } from "../storage/store.ts";
import { canonical, resolveGrant } from "./security.ts";
import { agentFilePolicyMatchers } from "./agent-file-policy-store.ts";
import { FILE_POLICY_DENIED, FILE_POLICY_DENIED_MESSAGE } from "../contracts/agent-file-policy.ts";
import type { ToolEffectLedger } from "./tool-effects.ts";
import type { ManagedGitFamily } from "../capabilities/git-access.ts";
import { threadData } from "./ui-admission.ts";

type Lease = { id: string; threadId: string; clientId: string; fields: string[]; expiresAt: number };

const id = z.string().min(1).max(500);
const pathEvidence = z.string().min(1).max(32768).refine(value => !Array.from(value).some(character => character.charCodeAt(0) < 32));
const identityEvidenceSchema = z.strictObject({ dev: z.string().regex(/^\d{1,20}$/), ino: z.string().regex(/^\d{1,20}$/) });
const resourceGrantEvidenceSchema = z.looseObject({
  id, threadId: id,
  kind: z.enum(["project", "file", "database", "export", "attachment"]),
  path: pathEvidence,
  label: z.string(),
  writable: z.boolean(),
  createdAt: z.string().min(1).max(100),
  identity: identityEvidenceSchema.optional(),
});
const leaseEvidenceSchema = z.strictObject({
  id, threadId: id, clientId: z.string().min(1).max(200),
  fields: z.array(z.string()),
  expiresAt: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
});
const artifactEvidenceSchema = z.looseObject({
  id, threadId: id, stateId: id,
  revision: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  kind: z.enum(["structured", "widget"]),
  lifecycle: z.enum(["active", "archived"]),
  placement: z.enum(["inline", "expanded"]),
  pinned: z.boolean(),
  widget: z.looseObject({
    stateSchemaVersion: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    stateSchema: z.record(z.string(), z.unknown()),
    eventSchema: z.record(z.string(), z.unknown()),
  }).nullable(),
});
const userStateEvidenceSchema = z.looseObject({
  id, threadId: id,
  revision: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  schemaVersion: z.number().int().positive().max(1000000),
  values: z.record(z.string(), z.unknown()),
});
const workspaceBindingEvidenceSchema = z.looseObject({ id, threadId: id, projectId: id, path: pathEvidence });
const localWorkspaceProjectEvidenceSchema = z.looseObject({ authority: z.looseObject({ kind: z.literal("local") }) });

function invalidServiceEvidence(): never {
  throw new HarnessError("SERVICE_STORE_INVALID", "Durable service authority evidence is invalid.");
}
function checkedServiceEvidence<Schema extends z.ZodTypeAny>(schema: Schema, value: unknown): z.infer<Schema> {
  const parsed = schema.safeParse(value);
  if (!parsed.success) invalidServiceEvidence();
  return parsed.data;
}
function entityThreadId(store: Store, kind: string, entityId: string): string | null | undefined {
  const row = store.db.prepare("SELECT thread_id AS threadId FROM entities WHERE kind=? AND id=?").get(kind, entityId) as { threadId: string | null } | undefined;
  return row?.threadId;
}
function assertEntityCustody(store: Store, kind: string, entityId: string, threadId: string): void {
  if (entityThreadId(store, kind, entityId) !== threadId) invalidServiceEvidence();
}

/** Cross-domain calls a `ServiceResources` needs back into `Service`. */
export interface ServiceResourcesHost {
  store: Store;
  effects: ToolEffectLedger;
  thread(id: string): Thread;
  hasGate(id: string): boolean;
  approvedWriteHooks(): boolean;
  context(
    threadId: string,
    signal: AbortSignal,
  ): {
    resolveResource(id: string, relativePath?: string, write?: boolean): Promise<string>;
    withResource?<T>(id: string, relativePath: string | undefined, write: boolean, action: (filename: string) => Promise<T>): Promise<T>;
    publishData(value: unknown, provenance: string): DataRecord;
    progress(message: string, counts?: Record<string, number>): unknown;
    denyFilePath?(path: string): boolean;
    managedGitFamily?(cwd: string): ManagedGitFamily | undefined | Promise<ManagedGitFamily | undefined>;
  };
}

const now = () => new Date().toISOString();

/**
 * The resources/artifacts/data domain: mutation gates, artifact and state
 * lookup, leases, resource-grant resolution, dataset reads/publishes, approved
 * write origins, and the read-only domain surface for agent children.
 */
export class ServiceResources {
  constructor(private readonly host: ServiceResourcesHost) {}

  assertMutation(threadId: string): void {
    const { host } = this;
    host.effects.assertAdmissionsEnabled();
    const thread = host.thread(threadId);
    if (thread.mode === "plan") throw new HarnessError("PLAN_MODE", "Plan mode is read-only. Switch to Build before preparing or approving a change.");
    if (["stopped", "interrupted"].includes(thread.status)) throw new HarnessError("CANCELLED_RUN", "Resume this thread before starting operations");
    if (host.hasGate(threadId)) throw new HarnessError("REQUEST_GATED", "A pending decision must be resolved before a new operation");
  }

  artifact(threadId: string, artifactId: unknown): ArtifactRecord {
    const stored = typeof artifactId === "string" ? this.host.store.get<ArtifactRecord>("artifact", artifactId) : null;
    if (!stored) throw new HarnessError("NOT_FOUND", "Artifact is not available to this thread");
    const artifact = checkedServiceEvidence(artifactEvidenceSchema, stored) as unknown as ArtifactRecord;
    if (artifact.id !== artifactId) invalidServiceEvidence();
    if (artifact.threadId !== threadId) throw new HarnessError("NOT_FOUND", "Artifact is not available to this thread");
    assertEntityCustody(this.host.store, "artifact", artifactId, artifact.threadId);
    return artifact;
  }

  state(threadId: string, stateId: unknown): UserStateRecord {
    const stored = typeof stateId === "string" ? this.host.store.get<UserStateRecord>("userState", stateId) : null;
    if (!stored) throw new HarnessError("NOT_FOUND", "State is not available to this thread");
    const state = checkedServiceEvidence(userStateEvidenceSchema, stored) as unknown as UserStateRecord;
    if (state.id !== stateId) invalidServiceEvidence();
    if (state.threadId !== threadId) throw new HarnessError("NOT_FOUND", "State is not available to this thread");
    assertEntityCustody(this.host.store, "userState", stateId, state.threadId);
    return state;
  }

  lease(stateId: string): Lease | null {
    const stored = this.host.store.get<Lease>("lease", stateId);
    if (!stored) return null;
    const lease = checkedServiceEvidence(leaseEvidenceSchema, stored) as Lease;
    if (lease.id !== stateId) invalidServiceEvidence();
    assertEntityCustody(this.host.store, "lease", stateId, lease.threadId);
    return lease.expiresAt > Date.now() ? lease : null;
  }

  async resolveResource(threadId: string, resourceId: string, relativePath?: string, write = false): Promise<string> {
    const stored = this.host.store.get<ResourceGrant>("resource", resourceId);
    if (!stored) throw new HarnessError("CAPABILITY_DENIED", "Resource is not granted to this thread");
    const grant = checkedServiceEvidence(resourceGrantEvidenceSchema, stored) as unknown as ResourceGrant;
    if (grant.id !== resourceId) invalidServiceEvidence();
    if (grant.threadId !== threadId) throw new HarnessError("CAPABILITY_DENIED", "Resource is not granted to this thread");
    assertEntityCustody(this.host.store, "resource", resourceId, grant.threadId);
    const candidate = await resolveGrant(grant, relativePath, write, this.host.store.dataDir);
    await this.assertAgentFilePolicy(threadId, grant, candidate);
    return candidate;
  }

  private filePolicyGuards = new Map<string, { denies: (path: string) => boolean }>();

  agentFilePolicy(threadId: string) {
    const projectId = this.host.store.get<Thread>("thread", threadId)?.projectId ?? null;
    const guard = agentFilePolicyMatchers(this.host.store, projectId);
    const key = `${projectId ?? ""}@${guard.revision}`;
    let cached = this.filePolicyGuards.get(key);
    if (!cached) { cached = guard; if (this.filePolicyGuards.size > 64) this.filePolicyGuards.clear(); this.filePolicyGuards.set(key, cached); }
    return cached;
  }

  async assertAgentFilePolicy(threadId: string, grant: ResourceGrant, candidate: string) {
    const rootRelative = grant.kind === "project"
      ? relative(await canonical(grant.path), candidate).split(sep).join("/")
      : basename(candidate);
    if (this.agentFilePolicy(threadId).denies(rootRelative)) throw new HarnessError(FILE_POLICY_DENIED, FILE_POLICY_DENIED_MESSAGE);
  }

  data(threadId: string, id: string, revision?: number): DataRecord {
    return threadData(this.host.store, threadId, id, revision);
  }

  publishData(threadId: string, value: unknown, provenance: string): DataRecord {
    const { host } = this;
    if (Buffer.byteLength(JSON.stringify(value)) > 8 * 1024 * 1024) throw new HarnessError("INVALID_INPUT", "Dataset exceeds the 8 MiB import limit");
    const record: DataRecord = { id: randomUUID(), threadId, revision: 1, value, provenance, createdAt: now() };
    host.store.internal("data.published", threadId, () => {
      host.store.put("data", record.id, threadId, record);
      host.store.put("dataVersion", record.id + "@1", threadId, record);
      return { id: record.id, revision: 1 };
    });
    return record;
  }

  writeOrigin(thread: Thread, authority?: RunContext): ApprovedWriteOrigin | undefined {
    const { host } = this;
    if (!host.approvedWriteHooks() || !authority || thread.sideParentId || thread.kind === "delegate" || !thread.sessionPath || !thread.modelId || !thread.projectId || !thread.workspaceId) return;
    const storedBinding = host.store.get<{ id: string; threadId: string; projectId: string; path: string }>("workspaceBinding", thread.workspaceId),
      storedProject = host.store.get<{ authority: { kind: string } }>("workspaceProject", thread.projectId);
    if (!storedBinding || !storedProject) return;
    const binding = checkedServiceEvidence(workspaceBindingEvidenceSchema, storedBinding),
      project = checkedServiceEvidence(localWorkspaceProjectEvidenceSchema, storedProject);
    if (binding.id !== thread.workspaceId) invalidServiceEvidence();
    if (entityThreadId(host.store, "workspaceProject", thread.projectId) !== null) invalidServiceEvidence();
    if (binding.threadId !== thread.id || binding.projectId !== thread.projectId || project.authority.kind !== "local") return;
    return {
      ...authority,
      sessionPath: thread.sessionPath,
      modelId: thread.modelId,
      accountId: thread.accountId ?? null,
      projectId: thread.projectId,
      workspaceId: thread.workspaceId,
      projectRoot: binding.path,
    };
  }

  /** M09 read-role domain context: resources resolve read-only, operation
   * preparation is denied before effects, evidence publishing stays open. */
  agentReadDomain(threadId: string, signal = new AbortController().signal) {
    const { host } = this;
    host.effects.assertAdmissionsEnabled();
    const domain = host.context(threadId, signal);
    return {
      threadId,
      signal,
      resolveResource: async (id: string, path?: string, write?: boolean) => {
        if (write) throw new HarnessError("AGENT_TOOL_DENIED", "Read-only resource access");
        return domain.resolveResource(id, path, false);
      },
      ...(domain.withResource
        ? {
            withResource: <T>(id: string, path: string | undefined, write: boolean, action: (filename: string) => Promise<T>) => {
              if (write) throw new HarnessError("AGENT_TOOL_DENIED", "Read-only resource access");
              return domain.withResource!(id, path, false, action);
            },
          }
        : {}),
      denyFilePath: (path: string) => domain.denyFilePath?.(path) ?? false,
      managedGitFamily: domain.managedGitFamily,
      publishData: (value: unknown, provenance: string) => domain.publishData(value, provenance),
      prepareOperation: (): never => {
        throw new HarnessError("AGENT_TOOL_DENIED", "Agent children cannot prepare operations");
      },
      progress: (message: string, counts?: Record<string, number>) => domain.progress(message, counts),
    };
  }
}
