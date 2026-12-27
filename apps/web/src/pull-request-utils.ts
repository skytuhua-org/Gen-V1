import { z } from 'zod';
import { Sha256HexCaseInsensitive } from '../../../packages/contracts/hashing.ts';
import {
  workspaceActionEnvelopeSchema,
  workspaceActionPayloadSchemas,
} from '../../../packages/contracts/workspace-action-outcomes';
import { plainErrorText } from './PanelEmptyState';

export const prMessage = (error: unknown) =>
  plainErrorText(error, 'Could not complete this pull request request.');

const gitHead = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i);
const gitRevision = Sha256HexCaseInsensitive;
export const prActionSchema = workspaceActionEnvelopeSchema.extend({ type: z.enum(['create-pr', 'review-pr']) });
const prPendingSchema = z
  .object({ owner: z.string().max(2048), command: prActionSchema })
  .refine(value => workspaceActionPayloadSchemas[value.command.type].safeParse(value.command.payload).success);
export const prJournalSchema = z.object({
  version: z.literal(1),
  draft: z.boolean(),
  title: z.string().max(200),
  body: z.string().max(64000),
  baseBranch: z.string().max(151),
  push: z.boolean(),
  link: z.string().max(32),
  basis: z
    .object({ head: gitHead, revision: gitRevision, branch: z.string().max(200), files: z.number().int().nonnegative() })
    .nullable(),
  selected: z.number().int().positive().nullable(),
  comments: z.record(
    z.string().regex(/^[1-9]\d*$/),
    z.object({ head: gitHead, revision: gitRevision, body: z.string().max(64000) }),
  ),
  pending: prPendingSchema.optional(),
});
export type PRJournal = z.infer<typeof prJournalSchema>;
export type PRPending = z.infer<typeof prPendingSchema>;
export const emptyPRJournal: PRJournal = {
  version: 1,
  draft: false,
  title: '',
  body: '',
  baseBranch: 'main',
  push: true,
  link: '',
  basis: null,
  selected: null,
  comments: {},
};

export interface PRDetails {
  item: {
    number: number;
    title: string;
    headRefOid: string;
    state: string;
    files: { path: string; additions: number; deletions: number }[];
    statusCheckRollup: unknown[];
  };
  head: string;
  revision: string;
  canReview: boolean;
  checkObservation?: {
    headOid: string;
    observedAt: string;
    state: string;
    checks: { name: string; status: string }[];
    stale: boolean;
    attempt: number;
    nextEligibleAt: string;
  };
}

const checkLabel: Record<string, string> = {
  SUCCESS: 'Passed',
  FAILURE: 'Failed',
  TIMED_OUT: 'Timed out',
  CANCELLED: 'Cancelled',
  SKIPPED: 'Skipped',
  NEUTRAL: 'Neutral',
  ACTION_REQUIRED: 'Needs action',
  IN_PROGRESS: 'Running',
  QUEUED: 'Queued',
  WAITING: 'Waiting',
  PENDING: 'Pending',
};

export const titleCase = (value: string) =>
  value ? value.charAt(0) + value.slice(1).toLowerCase().replace(/_/g, ' ') : value;

export type CheckRow = { name: string; state: 'pass' | 'fail' | 'pending' | 'skipped'; label: string; detailsUrl?: string };

export const checkRows = (rollup: unknown): CheckRow[] =>
  Array.isArray(rollup)
    ? rollup.map(check => {
        const entry = check as {
          name?: string;
          workflowName?: string;
          context?: string;
          status?: string;
          conclusion?: string;
          state?: string;
          detailsUrl?: string;
          targetUrl?: string;
        };
        const context = !entry.status && entry.state ? entry.state.toUpperCase() : '';
        const state: CheckRow['state'] =
          entry.status === 'COMPLETED'
            ? entry.conclusion === 'SUCCESS'
              ? 'pass'
              : entry.conclusion === 'NEUTRAL' || entry.conclusion === 'SKIPPED'
                ? 'skipped'
                : 'fail'
            : entry.status
              ? 'pending'
              : context
                ? context === 'SUCCESS'
                  ? 'pass'
                  : context === 'FAILURE' || context === 'ERROR'
                    ? 'fail'
                    : 'pending'
                : 'pending';
        return {
          name: entry.name ?? entry.workflowName ?? entry.context ?? 'Check',
          state,
          label: entry.status
            ? entry.status === 'COMPLETED'
              ? checkLabel[entry.conclusion ?? ''] ?? entry.conclusion ?? 'Completed'
              : checkLabel[entry.status ?? ''] ?? entry.status ?? 'Pending'
            : context
              ? titleCase(context)
              : 'Pending',
          detailsUrl: entry.detailsUrl ?? entry.targetUrl,
        };
      })
    : [];

export const checkSummary = (checks: CheckRow[]) =>
  (
    [
      ['fail', 'failed'],
      ['pending', 'running'],
      ['pass', 'passed'],
      ['skipped', 'skipped'],
    ] as const
  )
    .flatMap(([state, word]) => {
      const count = checks.filter(check => check.state === state).length;
      return count ? [`${count} ${word}`] : [];
    })
    .join(' · ');

export const validateLinkNumber = (raw: string): number | null => {
  const trimmed = raw.trim();
  if (!/^\d{1,10}$/.test(trimmed)) return null;
  const n = Number(trimmed);
  return n >= 1 && n <= 2147483647 ? n : null;
};
