import { randomUUID } from "node:crypto";
import { intakeV1Schema } from "../contracts/background-work.ts";
import { digest, type Store } from "../storage/store.ts";
import { storedIntakeDelivery, type IntakeConfig, type IntakeRecord } from "./external-intake-state.ts";

export interface PolledIntakeIngestInput {
  store: Store;
  config: IntakeConfig;
  installation: string;
  records: unknown[];
  expectedRepositoryUrl: string;
  verifiedRepositories: ReadonlySet<string>;
  indeterminateRepositories: ReadonlySet<string>;
  capturedAt: string;
}

/** Materialize one polled issue page set into durable delivery and proposal
 * custody atomically. External text remains evidence only; no field here
 * authorizes execution. */
export function ingestPolledIntakeRecords(input: PolledIntakeIngestInput): { proposals: number; duplicates: number; rejected: number } {
  const { store, config, installation, records, expectedRepositoryUrl, verifiedRepositories, indeterminateRepositories, capturedAt } = input;
  return store.internal("intake.polled", null, () => {
    let proposals = 0, duplicates = 0, rejected = 0;
    for (const entry of records) {
      if (entry === null || typeof entry !== "object" || Array.isArray(entry)) { rejected++; continue; }
      const record = entry as { node_id?: unknown; number?: unknown; title?: unknown; html_url?: unknown; updated_at?: unknown; repository_url?: unknown; pull_request?: unknown };
      if (typeof record.node_id !== "string" || typeof record.number !== "number" || typeof record.title !== "string" || typeof record.html_url !== "string" || typeof record.updated_at !== "string" || typeof record.repository_url !== "string") {
        rejected++;
        continue;
      }
      if (record.pull_request) continue; // issue records only
      const deliveryKey = JSON.stringify([config.repositoryId, record.node_id, record.updated_at]);
      if (storedIntakeDelivery(store, deliveryKey)) { duplicates++; continue; }
      // Indeterminate provenance defers the record to a later poll without
      // a dedup key or a rejection record — it is neither seen nor decided.
      if (indeterminateRepositories.has(record.repository_url)) continue;
      store.put("intakeDelivery", deliveryKey, null, { repositoryId: config.repositoryId, eventId: record.node_id, updatedAt: record.updated_at, capturedAt });
      // Wrong repository: captured and rejected, never proposed or executed.
      if (record.repository_url !== expectedRepositoryUrl && !verifiedRepositories.has(record.repository_url)) {
        rejected++;
        const intakeId = randomUUID();
        const rejectedRecord: IntakeRecord = {
          ...intakeV1Schema.parse({
            intakeId, sourceInstallation: installation, repositoryId: config.repositoryId,
            eventId: record.node_id, deliveryId: deliveryKey, payloadDigest: digest(record), receivedAt: capturedAt,
            proposedTask: { title: record.title.slice(0, 300) || "Untitled", sourceUrl: record.html_url.slice(0, 2048), issueNumber: record.number },
            disposition: "REJECTED",
          }),
          issueUpdatedAt: record.updated_at, updatedAt: capturedAt, rejectionReason: "WRONG_REPOSITORY", decision: null,
        };
        store.put("intakeRecord", intakeId, null, rejectedRecord);
        continue;
      }
      const intakeId = randomUUID();
      const proposed: IntakeRecord = {
        ...intakeV1Schema.parse({
          intakeId, sourceInstallation: installation, repositoryId: config.repositoryId,
          eventId: record.node_id, deliveryId: deliveryKey, payloadDigest: digest(record), receivedAt: capturedAt,
          proposedTask: { title: record.title.slice(0, 300) || "Untitled", sourceUrl: record.html_url.slice(0, 2048), issueNumber: record.number },
          disposition: "PROPOSED",
        }),
        issueUpdatedAt: record.updated_at, updatedAt: capturedAt, rejectionReason: null, decision: null,
      };
      store.put("intakeRecord", intakeId, null, proposed);
      proposals++;
    }
    return { proposals, duplicates, rejected };
  }) as { proposals: number; duplicates: number; rejected: number };
}
