import { test, expect, CATALOG_HOST_PAGE_URL, CATALOG_FIXTURE_LABEL } from '../composer-catalog-host-fixture.ts';

// Regression for issue #2808: a transient /api/models 429 previously left the
// composer permanently disabled ("Connect an available model in Settings to
// send.") because nothing re-read the catalog after the host's rate-limit
// window reset. This test uses the real per-session host budget (30 reads per
// 60 seconds) and the real composer — no interception, no weakened limiter.
test('composer recovers model availability after a transient catalog rate limit without reload', async ({ page, catalogHost }) => {
  test.setTimeout(220_000);
  await page.goto(CATALOG_HOST_PAGE_URL);
  const send = page.getByRole('button', { name: 'Send message', exact: true });
  const model = page.getByRole('combobox', { name: 'Model', exact: true });
  await expect(model).toHaveText(CATALOG_FIXTURE_LABEL);
  const healthyReads = catalogHost.modelRequests.length;
  expect(healthyReads).toBeGreaterThan(0);
  expect(catalogHost.modelRequests.every(request => request.status === 200)).toBe(true);

  // Saturate the real per-session budget exactly the way organic same-thread
  // reload churn did in the Windows failures: ordinary authenticated GETs from
  // the same session until the host itself refuses.
  const statuses = await page.evaluate(async () => {
    const out: number[] = [];
    for (let attempt = 0; attempt < 45; attempt++) {
      const response = await fetch('/api/models', { credentials: 'same-origin', cache: 'no-store' });
      out.push(response.status);
      if (response.status === 429) break;
    }
    return out;
  });
  expect(statuses).toContain(429);

  // A fresh workspace load against the saturated budget reproduces the failure
  // mode: the catalog cannot load and the composer is unavailable. The draft is
  // required because Send is legitimately disabled for an empty composer even
  // when a model is available.
  await page.reload();
  const draft = page.getByRole('textbox', { name: 'Message', exact: true });
  await expect(draft).toBeVisible();
  await draft.click();
  await draft.fill('Recover after the rate limit window.');
  await expect(draft).toHaveValue('Recover after the rate limit window.');
  await expect.poll(() => catalogHost.modelRequests.filter(request => request.status === 429).length).toBeGreaterThan(0);

  // The scheduled recovery re-read must restore availability on its own once
  // the host window resets. Retry-After was observed at 51-56 seconds in the
  // Windows traces; the bound here covers the full window plus the re-read.
  await expect(send).toBeEnabled({ timeout: 150_000 });
  await expect(model).toHaveText(CATALOG_FIXTURE_LABEL);
  const recoveryReads = catalogHost.modelRequests.filter(request => request.status === 200).length;
  expect(recoveryReads).toBeGreaterThan(healthyReads);
});
