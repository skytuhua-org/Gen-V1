import { sha256Hex } from './hash.ts';
import type { Message } from '../contracts/index.ts';
import { PROJECT_MEMORY_LIMITS as LIMITS, memorySourceRefV1Schema, type MemoryAccess, type MemorySourceRefV1, type MemorySourceSnapshot } from '../contracts/project-memory.ts';
import { digest, Store } from '../storage/store.ts';
import { storedAuthorityResource } from './authority-entity-state.ts';
import { readBoundFile, withResourceGrant } from './file-access.ts';
import { memoryContainsSecret } from './memory-publication.ts';
import {
  checkedStoredMemory,
  fail,
  memorySourceSnapshotSchema,
  parseStoredMemoryJson,
  physicalMatches,
  sqlJson,
} from './project-memory-state.ts';

export interface ProjectMemorySourceCustodyHost {
  requireEnabled(access: MemoryAccess): void;
  assertAccess(access: MemoryAccess): void;
  assertJsonRows(kind: string): void;
  sourceThread(access: MemoryAccess, threadId: string): void;
  settled(access: MemoryAccess, threadId: string): void;
  sourceExcluded(access: MemoryAccess, ref: MemorySourceRefV1): boolean;
  deletionSourceExclusions(access: MemoryAccess): string[];
}

/** Owns retained memory-source authorization, capture, and immutable reuse. The
 * coordinator remains the project/access authority boundary; this module owns
 * only source custody mechanics. */
export class ProjectMemorySourceCustody {
  constructor(private readonly store: Store, private readonly host: ProjectMemorySourceCustodyHost) {}

  sourceAvailable(access: MemoryAccess, ref: MemorySourceRefV1): boolean {
    try { this.host.assertAccess(access); return this.authorizedSource(access, ref, new Set(this.host.deletionSourceExclusions(access))); }
    catch { return false; }
  }
  authorizedSource(access: MemoryAccess, ref: MemorySourceRefV1, excluded: ReadonlySet<string>): boolean {
    try { this.host.sourceThread(access, ref.ownerThreadId); if (excluded.has(ref.digest)) return false;
      const storedSource = this.store.get('projectMemorySource', digest(ref));
      const source = storedSource ? checkedStoredMemory(memorySourceSnapshotSchema, storedSource) : undefined;
      if (ref.sourceKind === 'FILE') {
        const grant = source?.fileGrant && storedAuthorityResource(this.store, source.fileGrant.resourceId);
        if (!grant || grant.threadId !== ref.ownerThreadId || !['project', 'file'].includes(grant.kind) || !grant.identity || !physicalMatches({path: grant.path, identity: grant.identity}, grant.kind === 'file' ? 'file' : 'directory') || digest(grant) !== source!.fileGrant!.grantDigest) return false;
      }
      return !!source && digest(source.ref) === digest(ref) && source.projectIdentity === access.projectIdentity && source.accountId === access.accountId && sha256Hex(source.content) === ref.digest;
    } catch { return false; }
  }
  saveSource(access: MemoryAccess, source: MemorySourceSnapshot): MemorySourceRefV1 {
    this.host.requireEnabled(access); this.host.settled(access, source.ref.ownerThreadId);
    if (Buffer.byteLength(source.content) > LIMITS.sourceBytes || memoryContainsSecret(source.content) || this.host.sourceExcluded(access, source.ref)) fail('The source is secret-bearing, excluded, or exceeds the bounded source cut.');
    const key = digest(source.ref), storedExisting = this.store.get('projectMemorySource', key);
    const existing = storedExisting ? checkedStoredMemory(memorySourceSnapshotSchema, storedExisting) : undefined;
    if (existing) { if (digest(existing) !== digest(source)) fail('Source digest collision.'); if (!this.sourceAvailable(access, existing.ref)) fail('The retained source is no longer authorized.', 'MEMORY_SOURCE_DENIED'); return structuredClone(existing.ref); }
    // A retry preserves the first immutable capture. Scope and all revision /
    // grant fields participate in the indexed lookup; plaintext equality and
    // current authorization are checked before any retained ref is returned.
    this.host.assertJsonRows('projectMemorySource');
    const previous = this.store.db.prepare(`SELECT body FROM entities INDEXED BY project_memory_sources_revision_v2
      WHERE kind='projectMemorySource' AND json_valid(body)=1 AND ${sqlJson('$.projectIdentity')}=? AND ${sqlJson('$.accountId')} IS ?
      AND ${sqlJson('$.ref.ownerThreadId')}=? AND ${sqlJson('$.ref.sourceKind')}=? AND ${sqlJson('$.ref.sourceId')}=?
      AND ${sqlJson('$.ref.sourceRevision')}=? AND ${sqlJson('$.ref.digest')}=? AND ${sqlJson('$.ref.observedStatus')}=?
      AND ${sqlJson('$.fileGrant.resourceId')} IS ? AND ${sqlJson('$.fileGrant.grantDigest')} IS ?
      ORDER BY ${sqlJson('$.ref.capturedSeq')},id LIMIT 1`).get(source.projectIdentity, source.accountId, source.ref.ownerThreadId, source.ref.sourceKind, source.ref.sourceId, source.ref.sourceRevision, source.ref.digest, source.ref.observedStatus, source.fileGrant?.resourceId ?? null, source.fileGrant?.grantDigest ?? null) as {body: string} | undefined;
    if (previous) {
      const retained = parseStoredMemoryJson(memorySourceSnapshotSchema, previous.body);
      if (digest({...retained, ref: {...retained.ref, capturedSeq: source.ref.capturedSeq}}) === digest(source) && this.sourceAvailable(access, retained.ref)) return structuredClone(retained.ref);
    }
    const count = (this.store.db.prepare(`SELECT count(*) AS n FROM entities WHERE kind='projectMemorySource' AND json_valid(body)=1 AND ${sqlJson('$.projectIdentity')}=?`).get(access.projectIdentity) as { n: number }).n;
    if (count >= 1000) fail('The retained source limit was reached.');
    this.store.internal('project.memory.source.captured', access.threadId, () => { this.host.assertAccess(access); this.host.settled(access, source.ref.ownerThreadId); this.store.put('projectMemorySource', key, source.ref.ownerThreadId, source); return { digest: source.ref.digest, sourceRevision: source.ref.sourceRevision }; });
    return structuredClone(source.ref);
  }
  captureMessage(access: MemoryAccess, messageId: string): MemorySourceRefV1 {
    this.host.requireEnabled(access); const message = this.store.get<Message>('message', messageId);
    if (!message || message.role === 'activity') fail('This exact source message is unavailable.', 'NOT_FOUND');
    this.host.settled(access, message!.threadId);
    const ref = memorySourceRefV1Schema.parse({ ownerThreadId: message!.threadId, sourceKind: 'MESSAGE', sourceId: message!.id, sourceRevision: digest({ role: message!.role, createdAt: message!.createdAt, content: message!.content }), capturedSeq: this.store.sequence, digest: sha256Hex(message!.content), observedStatus: message!.role === 'assistant' ? 'PROPOSED' : 'REPORTED' });
    return this.saveSource(access, { ref, projectIdentity: access.projectIdentity, accountId: access.accountId, content: message!.content, label: `${message!.role} message ${message!.id}` });
  }
  async captureFile(access: MemoryAccess, resourceId: string, relativePath?: string): Promise<MemorySourceRefV1> {
    this.host.requireEnabled(access); this.host.settled(access, access.threadId);
    const resource = storedAuthorityResource(this.store, resourceId);
    if (!resource || resource.threadId !== access.threadId || !['project', 'file'].includes(resource.kind) || !resource.identity || !physicalMatches({path: resource.path, identity: resource.identity}, resource.kind === 'file' ? 'file' : 'directory')) fail('The source file needs a current physically bound owning resource grant.', 'MEMORY_SOURCE_DENIED');
    const bytes = await withResourceGrant(resource!, this.store.dataDir, relativePath, false, new AbortController().signal, path => readBoundFile(path, LIMITS.sourceBytes));
    this.host.assertAccess(access); this.host.settled(access, access.threadId);
    if (digest(resource) !== digest(storedAuthorityResource(this.store, resourceId))) fail('The file grant changed.', 'CAPABILITY_DENIED');
    let content: string; try { content = new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { fail('Only UTF-8 source files can be retained.'); }
    const ref = memorySourceRefV1Schema.parse({ ownerThreadId: access.threadId, sourceKind: 'FILE', sourceId: `${resourceId}:${relativePath ?? ''}`, sourceRevision: sha256Hex(content!), capturedSeq: this.store.sequence, digest: sha256Hex(content!), observedStatus: 'OBSERVED' });
    return this.saveSource(access, { ref, projectIdentity: access.projectIdentity, accountId: access.accountId, content: content!, label: relativePath ?? resource!.label, fileGrant: { resourceId, grantDigest: digest(resource) } });
  }
}
