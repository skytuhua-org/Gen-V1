import {describe, it} from 'vitest';
import {bundledBrowserFixture} from './fixtures/bundled-browser.ts';
import {expect} from '@playwright/test';

// Decision-level coverage for SkillLibrary learning controls (issue #3988):
// when automatic reviews are unsupported the affected controls are disabled
// and exactly one true status sentence renders; the supported state is
// unchanged.
const fixture = `
window.__bootError = '';
import('./apps/web/src/SkillLibrary').then(async ({SkillLibrary}) => {
  const React = await import('react');
  const {createRoot} = await import('react-dom/client');
  const preferences = {learningEnabled: true, learningApproval: true, learningInterval: 6, skillCurator: true};
  if (window.__unsupported === undefined) window.__unsupported = true;
  const snapshot = () => ({skills: [], skillProposals: [], learning: {supported: window.__unsupported ? false : true, status: 'idle', lastReview: null}});
  const root = createRoot(document.getElementById('root'));
  window.__render = () => root.render(React.createElement(SkillLibrary, {snapshot: snapshot(), preferences, update: async () => {}, refresh: async () => {}, busy: false}));
  window.__render();
  window.__booted = true;
}).catch(error => { window.__bootError = String(error && error.stack || error); });
`;

describe('SkillLibrary learning controls', () => {
  const browserFixture = bundledBrowserFixture(fixture, {closeTimeout: 45_000});
  const open = browserFixture.open;

  it('disables automatic-review controls and renders exactly one true sentence when unsupported', async () => {
    const page = await open({beforeScript: async target => {
      await target.addInitScript(() => { (window as any).__errors = []; window.addEventListener('error', e => (window as any).__errors.push(String(e.error ?? e.message))); });
      await target.addScriptTag({content: 'if(typeof crypto!=="undefined"&&!crypto.randomUUID)crypto.randomUUID=()=>"xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g,ch=>{const r=Math.random()*16|0;return(ch==="x"?r:(r&0x3|0x8)).toString(16);})'});
      await target.addStyleTag({path: 'apps/web/src/skill-library.css'});
    }});
    await expect.poll(() => page.evaluate(() => (window as any).__booted || (window as any).__bootError), {timeout: 10000}).toBeTruthy();
    const bootError = await page.evaluate(() => (window as any).__bootError);
    if (bootError) throw new Error('fixture boot: ' + bootError);
    const automatic = page.getByRole('switch', {name: 'Automatic learning reviews', exact: true});
    await expect(automatic).toBeDisabled({timeout: 8000});
    await expect(automatic).toHaveAttribute('aria-checked', 'true');
    // Approval gating and idle curation are independent of review support: they stay enabled.
    await expect(page.getByRole('switch', {name: 'Require approval for agent writes', exact: true})).toBeEnabled();
    await expect(page.getByRole('switch', {name: 'Idle curation', exact: true})).toBeEnabled();
    await expect(page.locator('.skill-review-interval input')).toBeDisabled();
    // Exactly one true sentence in the status block; no contradiction, no standalone duplicate.
    const status = page.locator('.skill-learning-status');
    await expect(status).toHaveText('Automatic reviews unavailable.');
    await expect(page.locator('.skill-notice')).toHaveCount(0);
    await expect(page.getByText('No learning review has run yet.', {exact: true})).toHaveCount(0);
  });

  it('keeps every control enabled and the fallback review copy when supported', async () => {
    const page = await open({beforeScript: async target => {
      await target.addScriptTag({content: 'if(typeof crypto!=="undefined"&&!crypto.randomUUID)crypto.randomUUID=()=>"xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g,ch=>{const r=Math.random()*16|0;return(ch==="x"?r:(r&0x3|0x8)).toString(16);})'});
    }});
    await expect.poll(() => page.evaluate(() => (window as any).__booted), {timeout: 10000}).toBeTruthy();
    await page.evaluate(() => { (window as any).__unsupported = false; (window as any).__render(); });
    await expect(page.getByRole('switch', {name: 'Automatic learning reviews', exact: true})).toBeEnabled({timeout: 8000});
    await expect(page.locator('.skill-review-interval input')).toBeEnabled();
    await expect(page.locator('.skill-learning-status')).toHaveText('No learning review has run yet.');
    await expect(page.getByText('Automatic reviews unavailable.', {exact: true})).toHaveCount(0);
  });
});
