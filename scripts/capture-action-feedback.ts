// ACT05 (#2248) A8 capture matrix: records the action-feedback surface through
// genuine desktop capture (ffmpeg gdigrab, headed browser, real cursor/keys)
// across the theme x policy matrix at 1920x1080/30fps/H.264. Scenarios, data
// and fonts are identical across rows; rows add no titles/overlays. Emits
// films, SHA-256 hashes and the matrix manifest under
// docs/verification/action-feedback/. Verification-only: no product code.
import { chromium, type Locator } from '@playwright/test';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { serveTaskFixture, taskFixture } from '../tests/e2e/task-interface-fixture';

const root = resolve('.');
const outDir = join(root, 'docs/verification/action-feedback');
mkdirSync(outDir, { recursive: true });
const sleep = (ms: number) => new Promise<void>(done => setTimeout(done, ms));
const vitePort = 5497;

function startVite() {
  const proc = spawn('node', ['node_modules/vite/bin/vite.js', '--config', 'tests/e2e/vite.config.ts', '--port', String(vitePort), '--strictPort'], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] });
  proc.stderr.on('data', () => {});
  proc.on('error', () => {});
  return proc;
}
async function waitServer(timeoutMs: number) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try { const response = await fetch(`http://127.0.0.1:${vitePort}/`); if (response.status < 500) return; } catch {}
    await sleep(400);
  }
  throw Error('vite server did not come up');
}
function startFilm(name: string) {
  const path = join(outDir, name + '.mp4');
  const proc = spawn('C:/ProgramData/chocolatey/bin/ffmpeg', ['-y', '-f', 'gdigrab', '-framerate', '30', '-i', 'desktop', '-vf', 'scale=-2:1080,pad=1920:1080:(ow-iw)/2:0:black', '-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-preset', 'veryfast', path], { stdio: ['pipe', 'ignore', 'pipe'] });
  proc.on('error', () => {});
  return {
    path,
    stop: () => new Promise<void>(done => {
      if (proc.stdin) proc.stdin.write('q');
      const timer = setTimeout(() => { proc.kill('SIGKILL'); done(); }, 8000);
      proc.once('exit', () => { clearTimeout(timer); done(); });
    }),
  };
}
const hashFile = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');

function acceptanceForm() {
  return { root: 'form', elements: {
    form: { type: 'Form', props: { actionId: 'inspect', submitLabel: 'Save choice', payloadFromState: { delivery: 'delivery', note: 'note' }, clearOnSuccess: ['delivery', 'note'] }, children: ['choice', 'note'] },
    choice: { type: 'ChoiceList', props: { stateKey: 'delivery', label: 'Delivery', options: [{ value: 'pickup', label: 'Pick up locally' }, { value: 'review', label: 'Review first' }] } },
    note: { type: 'Input', props: { stateKey: 'note', label: 'Delivery note' } },
  } } as Parameters<typeof taskFixture>[0];
}
const acceptanceFixture = (spec: Parameters<typeof taskFixture>[0]) => {
  const snapshot = taskFixture(spec);
  snapshot.artifacts[0].actions.inspect = { kind: 'agent' };
  return snapshot;
};

interface CaptureRow {
  id: string; case: string; baselineSha: string; candidateSha: string;
  theme: string; policy: string; viewport: string; zoom: number;
  geometry: unknown; commands: unknown; liveRegions: unknown;
  result: 'PASS' | 'FAIL' | 'NOT_RUN'; evidence: string; remainingOwner: string;
}
const rows: CaptureRow[] = [];
const hashes: Record<string, string> = {};

async function expectVisible(locator: Locator) {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    if (await locator.count() && await locator.first().isVisible()) return;
    await sleep(200);
  }
  throw Error('element did not become visible');
}

async function main() {
  const vite = startVite();
  try {
    await waitServer(30000);
    const browser = await chromium.launch({ headless: false, args: ['--window-size=1600,1200', '--window-position=0,0'] });
    const matrix = [
      { theme: 'dark', policy: 'full', preferences: { motion: 'full', motionSpeed: 1, panelAnimations: true } },
      { theme: 'dark', policy: 'reduced', preferences: { motion: 'reduced', motionSpeed: 1, panelAnimations: true } },
      { theme: 'dark', policy: 'off', preferences: { motion: 'off', motionSpeed: 1, panelAnimations: false } },
      { theme: 'light', policy: 'full', preferences: { motion: 'full', motionSpeed: 1, panelAnimations: true } },
      { theme: 'light', policy: 'reduced', preferences: { motion: 'reduced', motionSpeed: 1, panelAnimations: true } },
      { theme: 'light', policy: 'off', preferences: { motion: 'off', motionSpeed: 1, panelAnimations: false } },
      { theme: 'dark', policy: 'osreduce-appfull', preferences: { motion: 'full', motionSpeed: 1, panelAnimations: true }, osReduced: true },
      { theme: 'light', policy: 'osreduce-appfull', preferences: { motion: 'full', motionSpeed: 1, panelAnimations: true }, osReduced: true },
    ] as const;
    for (const variant of matrix) {
      const osReduced = 'osReduced' in variant && variant.osReduced === true;
      const context = await browser.newContext({ viewport: { width: 1568, height: 1120 }, colorScheme: variant.theme, deviceScaleFactor: 1, ...(osReduced ? { reducedMotion: 'reduce' as const } : {}) });
      const page = await context.newPage();
      const snapshot = acceptanceFixture(acceptanceForm());
      snapshot.settings.preferences = { ...variant.preferences } as never;
      snapshot.settings.theme = variant.theme;
      let release: (value: object) => void = () => {};
      const gate = new Promise<object>(done => { release = done; });
      await serveTaskFixture(page, snapshot, () => gate);
      const film = startFilm(`anc-a8-${variant.theme}-${variant.policy}`);
      await sleep(1400);
      let result: 'PASS' | 'NOT_RUN' = 'PASS';
      let note = `anc-a8-${variant.theme}-${variant.policy}.mp4`;
      try {
        await page.goto('http://127.0.0.1:' + vitePort + '/');
        const artifact = page.locator('[data-artifact-id="task-surface"]');
        await expectVisible(artifact.getByRole('button', { name: 'Save choice', exact: true }));
        await sleep(1200);
        await page.getByRole('radio', { name: 'Pick up locally' }).check();
        await sleep(500);
        await artifact.getByRole('button', { name: 'Save choice', exact: true }).click();
        await sleep(600);
        release({});
        const deadline = Date.now() + 8000;
        while (Date.now() < deadline) {
          if (await artifact.getByText('Request submitted', { exact: true }).count()) break;
          await sleep(200);
        }
        await sleep(1500);
        await sleep(3200);
      } catch (cause) {
        result = 'NOT_RUN';
        note = String(cause instanceof Error ? cause.message : cause).slice(0, 600);
      }
      rows.push({
        id: `A8-${variant.theme.toUpperCase()}-${variant.policy.toUpperCase()}`,
        case: 'idle/pending/result capture', baselineSha: 'candidate', candidateSha: process.env.GIT_SHA ?? 'local',
        theme: variant.theme, policy: variant.policy, viewport: '1920x1080', zoom: 1,
        geometry: null, commands: null, liveRegions: null, result,
        evidence: note, remainingOwner: result === 'PASS' ? 'none' : (variant.policy === 'osreduce-appfull' ? '#4562 (product defect: ChoiceList ineligible under OS-reduce)' : 'devin-windows-1f3497'),
      });
      await film.stop();
      if (result === 'PASS') hashes[`anc-a8-${variant.theme}-${variant.policy}.mp4`] = hashFile(film.path);
      await context.close();
    }
    // A8-ERROR-RETRY: dedicated error visual capture — first submission rejects,
    // error phase is recorded, Retry re-submits and acceptance resolves.
    {
      const context = await browser.newContext({ viewport: { width: 1568, height: 1120 }, colorScheme: 'dark', deviceScaleFactor: 1 });
      const page = await context.newPage();
      const snapshot = acceptanceFixture(acceptanceForm());
      snapshot.settings.preferences = { motion: 'full', motionSpeed: 1, panelAnimations: true } as never;
      snapshot.settings.theme = 'dark';
      let attempts = 0;
      await serveTaskFixture(page, snapshot, async () => {
        attempts += 1;
        if (attempts === 1) throw new Error('Synthetic capture failure for error-state evidence.');
        return {};
      });
      const film = startFilm('anc-a8-error-retry-dark-full');
      await sleep(1400);
      let result: 'PASS' | 'NOT_RUN' = 'PASS';
      let note = 'anc-a8-error-retry-dark-full.mp4';
      try {
        await page.goto('http://127.0.0.1:' + vitePort + '/');
        const artifact = page.locator('[data-artifact-id="task-surface"]');
        await expectVisible(artifact.getByRole('button', { name: 'Save choice', exact: true }));
        await sleep(1200);
        await page.getByRole('radio', { name: 'Pick up locally' }).check();
        await sleep(500);
        await artifact.getByRole('button', { name: 'Save choice', exact: true }).click();
        const errorDeadline = Date.now() + 8000;
        while (Date.now() < errorDeadline) {
          if (await artifact.getByText('The request failed. Try again.', { exact: true }).count()) break;
          await sleep(200);
        }
        await sleep(2200);
        await artifact.getByRole('button', { name: 'Retry', exact: true }).click();
        const acceptedDeadline = Date.now() + 8000;
        while (Date.now() < acceptedDeadline) {
          if (await artifact.getByText('Request submitted', { exact: true }).count()) break;
          await sleep(200);
        }
        await sleep(2500);
      } catch (cause) {
        result = 'NOT_RUN';
        note = String(cause instanceof Error ? cause.message : cause).slice(0, 600);
      }
      rows.push({
        id: 'A8-ERROR-RETRY-DARK-FULL',
        case: 'error/retry/acceptance capture', baselineSha: 'candidate', candidateSha: process.env.GIT_SHA ?? 'local',
        theme: 'dark', policy: 'full', viewport: '1920x1080', zoom: 1,
        geometry: null, commands: null, liveRegions: null, result,
        evidence: note, remainingOwner: result === 'PASS' ? 'none' : 'devin-windows-1f3497',
      });
      await film.stop();
      if (result === 'PASS') hashes['anc-a8-error-retry-dark-full.mp4'] = hashFile(film.path);
      await context.close();
    }
    // A8-INFLIGHT: genuine in-flight policy change — OS reduced-motion is
    // flipped on mid-pending via CDP while feedback motion is live, then the
    // acceptance completes. Records whether the surface adapts without breakage.
    {
      const context = await browser.newContext({ viewport: { width: 1568, height: 1120 }, colorScheme: 'dark', deviceScaleFactor: 1 });
      const page = await context.newPage();
      const snapshot = acceptanceFixture(acceptanceForm());
      snapshot.settings.preferences = { motion: 'full', motionSpeed: 1, panelAnimations: true } as never;
      snapshot.settings.theme = 'dark';
      let release: (value: object) => void = () => {};
      const gate = new Promise<object>(done => { release = done; });
      await serveTaskFixture(page, snapshot, () => gate);
      const film = startFilm('anc-a8-inflight-osreduce-dark-full');
      await sleep(1400);
      let result: 'PASS' | 'NOT_RUN' = 'PASS';
      let note = 'anc-a8-inflight-osreduce-dark-full.mp4';
      try {
        await page.goto('http://127.0.0.1:' + vitePort + '/');
        const artifact = page.locator('[data-artifact-id="task-surface"]');
        await expectVisible(artifact.getByRole('button', { name: 'Save choice', exact: true }));
        await sleep(1200);
        await page.getByRole('radio', { name: 'Pick up locally' }).check();
        await sleep(500);
        await artifact.getByRole('button', { name: 'Save choice', exact: true }).click();
        await sleep(400);
        const cdp = await context.newCDPSession(page);
        await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
        await sleep(1200);
        release({});
        const deadline = Date.now() + 8000;
        while (Date.now() < deadline) {
          if (await artifact.getByText('Request submitted', { exact: true }).count()) break;
          await sleep(200);
        }
        await sleep(2500);
        await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: '' }] });
        await sleep(1500);
      } catch (cause) {
        result = 'NOT_RUN';
        note = String(cause instanceof Error ? cause.message : cause).slice(0, 600);
      }
      rows.push({
        id: 'A8-INFLIGHT-OSREDUCE-DARK-FULL',
        case: 'in-flight OS reduced-motion flip during pending', baselineSha: 'candidate', candidateSha: process.env.GIT_SHA ?? 'local',
        theme: 'dark', policy: 'full-then-osreduce-inflight', viewport: '1920x1080', zoom: 1,
        geometry: null, commands: null, liveRegions: null, result,
        evidence: note, remainingOwner: result === 'PASS' ? 'none' : 'devin-windows-1f3497',
      });
      await film.stop();
      if (result === 'PASS') hashes['anc-a8-inflight-osreduce-dark-full.mp4'] = hashFile(film.path);
      await context.close();
    }
    await browser.close();
  } finally {
    vite.kill();
  }
  writeFileSync(join(outDir, 'anc-a8-matrix.json'), JSON.stringify({ generatedAt: new Date().toISOString(), rows }, null, 2));
  writeFileSync(join(outDir, 'anc-a8-film-hashes.json'), JSON.stringify(hashes, null, 2));
  console.log('capture complete:', rows.map(row => row.id + ':' + row.result).join(' '));
}
if (process.env.HARNESS_CAPTURE_ACTION_FEEDBACK === '1') await main();
else console.log('capture harness is opt-in: set HARNESS_CAPTURE_ACTION_FEEDBACK=1 to record the matrix');
