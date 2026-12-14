import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { UsageDialog } from '../../../apps/web/src/UsageDialog';
import type { UsageProviderReport } from '../../../apps/web/src/usage-presentation';
import '@fontsource-variable/inter';
import '../../../apps/web/src/styles.css';
import '../../../apps/web/src/appearance.css';
import '../../../apps/web/src/usage-dialog.css';

export type UsageSetup = { reports?: UsageProviderReport[]; startOpen?: boolean };
const setup = (window as unknown as { usageSetup?: UsageSetup }).usageSetup ?? {};

function Fixture() {
  const [open, setOpen] = useState(setup.startOpen ?? true);
  const [reports, setReports] = useState<UsageProviderReport[]>(setup.reports ?? []);
  const [refreshes, setRefreshes] = useState(0);
  (window as unknown as { usageFixture: object }).usageFixture = {
    setOpen,
    setReports,
    refreshes: () => refreshes,
  };
  return <>
    <button type="button" onClick={() => setOpen(true)}>Open usage</button>
    <UsageDialog open={open} onClose={() => setOpen(false)} reports={reports} onRefresh={async () => { setRefreshes(count => count + 1); }} />
  </>;
}
createRoot(document.getElementById('root')!).render(<Fixture />);
