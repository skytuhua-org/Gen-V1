import {describe, it, beforeAll, afterAll} from 'vitest';
import {build} from 'esbuild';
import {chromium, expect, type Browser, type Page} from '@playwright/test';

// Issue #4562: a ChoiceList whose initial eligibility computation runs before
// the mount-time chain has settled can stick disabled forever when no
// incidental mutation in the observer's filter ever re-triggers the sync —
// under OS reduced motion the artifact entrance settles instantly, so that
// noise never happens. The fix observes the entrance-settle signal
// (data-entry-phase) and re-checks once after the first paint.
const fixture = `
import React, {useLayoutEffect} from 'react';
import {createRoot} from 'react-dom/client';
import {StateProvider} from '@json-render/react';
import {ChoiceValidationProvider} from './apps/web/src/task-context';
import {ChoiceList} from './apps/web/src/task-interface';

const choice = {stateKey: 'delivery', label: 'Delivery', options: [{value: 'pickup', label: 'Pick up locally'}, {value: 'review', label: 'Review first'}]};

function EntranceShell({children}: {children: React.ReactNode}) {
  const ref = React.useRef<HTMLDivElement>(null);
  // Mount already in the entering phase: the shell is visibility:hidden through
  // the entry-phase CSS below at the child's initial layout effect, so the
  // initial eligibility computation is false. Settle asynchronously — the
  // data-entry-phase mutation is the only visibility signal and carries no
  // hidden/inert/aria-hidden/class/style noise.
  useLayoutEffect(() => {
    const shell = ref.current!;
    // Settle after the first frame: the ResizeObserver initial notification has
    // already fired by then, so the entry-phase mutation is the ONLY remaining
    // signal — exactly the reduced-motion product defect window.
    const timer = setTimeout(() => { shell.dataset.entryPhase = 'settled'; }, 300);
    return () => clearTimeout(timer);
  }, []);
  return <div ref={ref} className="artifact" data-entry-phase="entering">{children}</div>;
}

function Harness() {
  return <StateProvider initialState={{values: {}}}>
    <ChoiceValidationProvider>
      <style>{'[data-entry-phase="entering"]{visibility:hidden}'}</style>
      <EntranceShell><ChoiceList element={{props: choice}} /></EntranceShell>
      <div hidden id="genuinely-hidden"><ChoiceList element={{props: {...choice, stateKey: 'hiddenChoice'}}} /></div>
    </ChoiceValidationProvider>
  </StateProvider>;
}
createRoot(document.getElementById('root')).render(<Harness />);
`;

describe('ChoiceList mount-settle eligibility (#4562)', () => {
  let browser: Browser, script: string;
  beforeAll(async () => {
    script = (await build({stdin: {contents: fixture, resolveDir: process.cwd(), loader: 'tsx'}, bundle: true, write: false, format: 'iife', platform: 'browser', jsx: 'automatic', loader: {'.css': 'empty'}, define: {'process.env.NODE_ENV': '"production"'}})).outputFiles[0]!.text;
    browser = await chromium.launch({headless: true, ...(process.env.GEN_TEST_CHROMIUM_EXECUTABLE ? {executablePath: process.env.GEN_TEST_CHROMIUM_EXECUTABLE} : process.platform === 'win32' ? {channel: 'msedge'} : {})});
  });
  afterAll(async () => { await browser?.close(); });
  async function open(): Promise<Page> {
    const page = await browser.newPage();
    await page.setContent('<div id="root"></div>');
    await page.addScriptTag({content: script});
    return page;
  }

  it('unsticks the fieldset when the entrance settles without incidental mutation noise', async () => {
    const page = await open();
    const pickup = page.getByRole('radio', {name: /Pick up locally/});
    // The control must become operable on its own — no window resize, no input.
    await expect(pickup).toBeEnabled({timeout: 8000});
    await pickup.check();
    await expect(pickup).toBeChecked();
  });

  it('keeps a genuinely hidden chain disabled', async () => {
    const page = await open();
    const hiddenRadio = page.locator('#genuinely-hidden input[type=radio]').first();
    await page.waitForTimeout(1500);
    // Negative control: the eligibility walk must still disable genuinely hidden chains.
    await expect(hiddenRadio).toBeDisabled();
  });
});
