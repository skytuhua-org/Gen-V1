import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

interface WorkflowStep {
  name?: string;
  uses?: string;
  with?: Record<string, unknown>;
}

interface WorkflowJob {
  name?: string;
  if?: string;
  permissions?: Record<string, string>;
  steps?: WorkflowStep[];
}

interface WorkflowDoc {
  name?: string;
  on?: Record<string, unknown>;
  permissions?: Record<string, string>;
  concurrency?: { group?: string; 'cancel-in-progress'?: unknown };
  jobs?: Record<string, WorkflowJob>;
}

function loadWorkflow(relativePath: string): { raw: string; doc: WorkflowDoc } {
  const raw = readFileSync(new URL(relativePath, import.meta.url), 'utf8').replaceAll('\r\n', '\n');
  const doc = parse(raw) as WorkflowDoc;
  return { raw, doc };
}

describe('workflow security configuration (#3785 T03)', () => {
  it('hardens CodeQL with persist-credentials:false and JS/TS + Python + Actions coverage', () => {
    const { doc } = loadWorkflow('../.github/workflows/codeql.yml');
    expect(doc.permissions).toEqual({ contents: 'read' });
    expect(doc.on).toHaveProperty('pull_request');
    expect(doc.on).toHaveProperty('push');
    // No merge_group trigger (#4550): the SARIF upload targets the ephemeral
    // gh-readonly-queue ref, which the code-scanning endpoint cannot resolve
    // once the queue entry merges or dequeues, so every merge-group run failed
    // deterministically at upload time with zero realized gate value — the
    // queue's required checks never included CodeQL. pull_request analyzes the
    // exact head and push analyzes the merged result, so coverage is unchanged.
    expect(doc.on).not.toHaveProperty('merge_group');
    expect(doc.on).toHaveProperty('schedule');

    const jobs = Object.values(doc.jobs ?? {});
    expect(jobs.length).toBeGreaterThanOrEqual(3);

    const languages = new Set<string>();
    for (const job of jobs) {
      expect(job.permissions).toEqual({ contents: 'read', 'security-events': 'write' });
      expect(job.if).toContain('draft == false');
      const checkout = job.steps?.find(step => step.uses?.startsWith('actions/checkout@'));
      expect(checkout, `checkout step missing in ${job.name}`).toBeDefined();
      expect(checkout?.with?.['persist-credentials']).toBe(false);

      const init = job.steps?.find(step => step.uses?.startsWith('github/codeql-action/init@'));
      expect(init, `codeql init step missing in ${job.name}`).toBeDefined();
      expect(init?.with?.['build-mode']).toBe('none');
      if (typeof init?.with?.languages === 'string') {
        languages.add(init.with.languages);
      }
    }

    expect(languages).toEqual(new Set(['javascript-typescript', 'python', 'actions']));
  });

  it('hardens agents-ui-evidence with path filter, draft guard, PR cancellation, persist-credentials:false, and rerun-safe artifact naming', () => {
    const { raw, doc } = loadWorkflow('../.github/workflows/agents-ui-evidence.yml');
    expect(doc.permissions).toEqual({ contents: 'read' });
    expect(doc.concurrency?.['cancel-in-progress']).toBe(true);

    const changes = doc.jobs?.changes;
    const evidence = doc.jobs?.evidence;
    expect(changes).toBeDefined();
    expect(evidence).toBeDefined();
    expect(changes?.if).toContain('draft == false');
    expect(evidence?.if).toContain('draft == false');
    expect(evidence?.if).toContain("needs.changes.outputs.skip != 'true'");

    for (const job of [changes!, evidence!]) {
      const checkout = job.steps?.find(step => step.uses?.startsWith('actions/checkout@'));
      expect(checkout?.with?.['persist-credentials']).toBe(false);
    }

    const upload = evidence?.steps?.find(step => step.uses?.startsWith('actions/upload-artifact@'));
    expect(upload?.with?.name).toBe(
      'agents-ui-evidence-${{ github.event.pull_request.head.sha }}-${{ github.run_id }}-${{ github.run_attempt }}',
    );
    expect(raw).not.toMatch(/name:\s*agents-ui-evidence-\$\{\{ github\.event\.pull_request\.head\.sha \}\}\s*$/m);
  });

  it('parses release.yml cleanly and ensures every upload/download artifact name is rerun-safe', () => {
    const { doc } = loadWorkflow('../.github/workflows/release.yml');
    const buildSteps = doc.jobs?.build?.steps ?? [];
    const publishSteps = doc.jobs?.publish?.steps ?? [];

    const uploads = buildSteps.filter(step => step.uses?.startsWith('actions/upload-artifact@'));
    const downloads = publishSteps.filter(step => step.uses?.startsWith('actions/download-artifact@'));
    expect(uploads.length).toBeGreaterThanOrEqual(2);
    expect(downloads.length).toBe(1);

    for (const step of [...uploads, ...downloads]) {
      const name = String(step.with?.name ?? '');
      expect(name).toContain('${{ github.run_id }}-${{ github.run_attempt }}');
    }

    const releaseUpload = uploads.find(step => String(step.with?.name).startsWith('desktop-release-'));
    expect(releaseUpload?.with?.name).toBe(downloads[0].with?.name);
  });
});
