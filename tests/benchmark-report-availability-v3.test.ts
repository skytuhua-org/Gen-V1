import { describe, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BenchmarkMeasurement, BenchmarkRecord, BenchmarkRun } from '../packages/contracts/implementation-evidence.ts';
import { benchmarkReportHtml } from '../scripts/research-baseline.ts';
import {startupBudgetFailures} from '../scripts/bench-startup.ts';

const unavailable: BenchmarkMeasurement = {
  elapsedMs: null, coldStartMs: null, firstPublicResponseMs: null, requests: null,
  inputBytes: null, outputBytes: null, cacheInputBytes: null, cacheOutputBytes: null,
  totalCostBytes: null, backgroundCostBytes: null, completionQuality: null,
};
const record = (baseline: BenchmarkRun | null, candidate: BenchmarkRun | null): BenchmarkRecord => ({
  fixture: 'unexecuted paired fixture', model: null, account: null,
  config: 'No provider configured', seed: 42, baseline, candidate,
  notes: ['Report rendering fixture only; no model workload executed.'],
});
const rows = (html: string): string[][] => [...html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/g)]
  .map(match => [...match[1]!.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/g)].map(cell => cell[1]!))
  .filter(cells => cells.length > 0);

function expectUnavailable(row: string[] | undefined, role: 'baseline' | 'candidate') {
  expect(row).toBeDefined();
  expect(row!.slice(0, 6)).toEqual([
    'unexecuted paired fixture', 'No provider configured', 'unavailable', role, 'UNAVAILABLE', '42',
  ]);
  expect(row!.slice(6, 19)).toEqual(Array(13).fill('unavailable'));
  expect(row![19]).toContain('no model workload executed');
}

describe('M01 unavailable paired benchmark evidence', () => {
  it('keeps both unavailable arms and the named fixture visible', () => {
    const result = rows(benchmarkReportHtml([record(null, null)]));
    expect(result).toHaveLength(2);
    expectUnavailable(result[0], 'baseline');
    expectUnavailable(result[1], 'candidate');
  });

  it('labels percentile latency and the small sample as exploratory without hiding quality or spend', () => {
    const baseline: BenchmarkRun = { role: 'baseline', status: 'PASS', measurement: { ...unavailable, elapsedMs: 10, firstPublicResponseMs: 8, totalCostBytes: 20, completionQuality: 1 } };
    const html = benchmarkReportHtml([record(baseline, null)]), result = rows(html);
    expect(html).toContain('Exploratory small sample');
    expect(html).toContain('same recorded fixture, model and config');
    expect(html).toContain('<th>elapsed p50</th><th>elapsed p95</th>');
    expect(html).toContain('<th>first public p50</th><th>first public p95</th>');
    expect(result[0]!.slice(6, 10)).toEqual(['10 ms', '10 ms', 'unavailable', '8 ms']);
    expect(result[0]![10]).toBe('8 ms');
    expect(result[0]![16]).toBe('20 B');
    expect(result[0]![18]).toBe('1');
  });

  it.each(['open', 'close'])('removes owned review directories when review host %s fails', async phase => {
    const [{ execFile }, { mkdtemp, readdir, rm }, { tmpdir }, { join }, { promisify }] = await Promise.all([
      import('node:child_process'), import('node:fs/promises'), import('node:os'), import('node:path'), import('node:util'),
    ]);
    const scratch = await mkdtemp(join(tmpdir(), 'startup-review-test-'));
    try {
      const source = `
        import { registerHooks } from 'node:module';
        const phase = ${JSON.stringify(phase)};
        const sources = {
          './review-host.ts': phase === 'open'
            ? 'export async function openReviewHost() { throw Error("injected review open failure"); }'
            : 'export async function openReviewHost() { return { async close() { throw Error("injected review close failure"); } }; }',
          '../apps/desktop/backend-policy.ts': 'export function nodeSidecarArguments() { return ["-e", "process.exit(1)"]; }',
        };
        registerHooks({ resolve(specifier, context, next) {
          if (context.parentURL?.endsWith('/scripts/bench-startup.ts') && Object.hasOwn(sources, specifier)) {
            return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(sources[specifier]) };
          }
          return next(specifier, context);
        } });
        process.argv.splice(1, 0, 'scripts/bench-startup.ts');
        await import('./scripts/bench-startup.ts');
      `;
      await expect(promisify(execFile)(process.execPath, [
        '--import', 'tsx', '--input-type=module', '--eval', source, '--', '--runs', '1', '--skip-browser',
      ], { encoding: 'utf8', windowsHide: true, timeout: 15_000, env: { ...process.env, TMPDIR: scratch, TEMP: scratch, TMP: scratch } })).rejects.toMatchObject({
        code: 1, stdout: '', stderr: expect.stringContaining('injected review ' + phase + ' failure'),
      });
      expect((await readdir(scratch)).filter(name => name.startsWith('bench-review-'))).toEqual([]);
    } finally { await rm(scratch, { recursive: true, force: true }); }
  }, 20_000);

  it('keeps an unavailable candidate beside an observed baseline', () => {
    const baseline: BenchmarkRun = { role: 'baseline', status: 'PASS', measurement: { ...unavailable, inputBytes: 123 } };
    const result = rows(benchmarkReportHtml([record(baseline, null)]));
    expect(result).toHaveLength(2);
    expect(result[0]![3]).toBe('baseline');
    expect(result[0]![4]).toBe('PASS');
    expect(result[0]![12]).toBe('123 B');
    expectUnavailable(result[1], 'candidate');
  });

  it('keeps an unavailable baseline beside an observed failed candidate', () => {
    const candidate: BenchmarkRun = { role: 'candidate', status: 'FAIL', measurement: unavailable };
    const result = rows(benchmarkReportHtml([record(null, candidate)]));
    expect(result).toHaveLength(2);
    expectUnavailable(result[0], 'baseline');
    expect(result[1]![3]).toBe('candidate');
    expect(result[1]![4]).toBe('FAIL');
  });

  it('preserves distinct present outcomes and unavailable counters', () => {
    const baseline: BenchmarkRun = { role: 'baseline', status: 'SETUP_FAILED', measurement: unavailable };
    const candidate: BenchmarkRun = { role: 'candidate', status: 'EXPECTED_NEGATIVE', measurement: unavailable };
    const result = rows(benchmarkReportHtml([record(baseline, candidate)]));
    expect(result.map(row => row[4])).toEqual(['SETUP_FAILED', 'EXPECTED_NEGATIVE']);
    for (const row of result) expect(row.slice(6, 19)).toEqual(Array(13).fill('unavailable'));
  });
});

const measurement=(name:string,value:number,samples_ms=[value])=>({name,samples_ms,p50:value,p95:value});
const host=()=>[measurement('review_host_boot_ms',100),measurement('snapshot_serialize_ms',10),measurement('store_snapshot_ms',10)];
const browser=()=>[measurement('first_render_ms',600),measurement('split_interaction_ms',150)];

describe('startup benchmark budget gate',()=>{
 it('refuses both zero-sample and omitted required metrics',()=>{
  const reports=[...host(),measurement('first_render_ms',0,[])];
  expect(startupBudgetFailures(reports,false)).toEqual(['BUDGET first_render_ms has no samples.','BUDGET split_interaction_ms has no samples.']);
 });

 it('does not treat a host or browser arm as measured just because its zero summary meets the ceiling',()=>{
  const reports=[...host().slice(1),...browser()];
  expect(startupBudgetFailures(reports,false)).toEqual(['BUDGET review_host_boot_ms has no samples.']);
 });

 it('excludes browser budgets only for an explicit host-only run',()=>{
  expect(startupBudgetFailures(host(),true)).toEqual([]);
  expect(startupBudgetFailures(host(),false)).toHaveLength(2);
 });

 it('preserves performance checks on observed metrics and ignores unbudgeted arms',()=>{
  expect(startupBudgetFailures([...host(),...browser(),measurement('host_boot_ms',0,[])],false)).toEqual([]);
  expect(startupBudgetFailures([...host(),measurement('first_render_ms',755),browser()[1]!],false)).toEqual(['BUDGET first_render_ms p95 755ms > 754.51ms']);
 });
});


// This decision does not open a review server or load its native PTY.
vi.mock('../scripts/review-host.ts',()=>({openReviewHost:vi.fn()}));
const {startupHostLaunch}=await import('../scripts/bench-startup.ts');

it('labels a missing startup bundle as a source fallback',async()=>{
 const root=await mkdtemp(join(tmpdir(),'harness-startup-launch-'));
 try {
  const source=join(root,'apps/server/main.ts');
  expect(startupHostLaunch(root,true)).toEqual({
   args:['--import',expect.stringContaining('tsx/dist/loader.mjs'),'--import',expect.stringContaining('trusted-module-resolution-preload.ts'),source],
   note:expect.stringMatching(/source fallback/i),
  });
 } finally { await rm(root,{recursive:true,force:true}); }
});

it('reports the actually selected source or available bundle',async()=>{
 const root=await mkdtemp(join(tmpdir(),'harness-startup-launch-'));
 try {
  const bundleDirectory=join(root,'dist/host'),bundle=join(bundleDirectory,'main.mjs');
  await mkdir(bundleDirectory,{recursive:true});await writeFile(bundle,'// synthetic bundle fixture');
  expect(startupHostLaunch(root,false)).toEqual({
   args:['--import',expect.stringContaining('tsx/dist/loader.mjs'),'--import',expect.stringContaining('trusted-module-resolution-preload.ts'),join(root,'apps/server/main.ts')],
   note:'node --import tsx apps/server/main.ts',
  });
  expect(startupHostLaunch(root,true)).toEqual({args:[bundle],note:'dist/host/main.mjs'});
 } finally { await rm(root,{recursive:true,force:true}); }
});
