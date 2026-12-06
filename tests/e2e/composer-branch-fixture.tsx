import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ComposerToolbar } from '../../apps/web/src/ComposerToolbar';
import { ComposerBranchChip } from '../../apps/web/src/ComposerBranchChip';
import { useProjectContext } from '../../apps/web/src/project-api';
import '../../apps/web/src/styles.css';
import '../../apps/web/src/shell.css';
import '../../apps/web/src/appearance.css';

const root = createRoot(document.getElementById('root')!);
const calls: string[] = [];
function Fixture() {
  const [threadId, setThreadId] = useState('task-thread');
  const project = useProjectContext('fixture-project', threadId);
  Object.assign(window, { composerBranchFixture: { calls, setThreadId, unmount: () => root.unmount() } });
  return <main className="app-shell">
    <section className="composer" style={{ width: 'min(100%,760px)', margin: 'auto', padding: 12 }}>
      <textarea aria-label="Draft" defaultValue="Keep this draft" />
      <ComposerToolbar threadProjectId="fixture-project" models={[{ id: 'test/model', provider: 'test', name: 'Fixture model' }]}
        modelId="test/model" thinkingLevel="" onModelChange={() => {}} onThinkingChange={() => {}}
        onProject={() => { calls.push('project'); }} onTranscript={() => {}}
        onChanges={() => { calls.push('changes'); }} onCreatePR={() => { calls.push('pr'); }}
        branchChip={<ComposerBranchChip projectId="fixture-project" threadId={threadId} context={project.context} onRefreshContext={project.refresh} onOpenChanges={() => { calls.push('changes'); }} />} />
    </section>
  </main>;
}
root.render(<Fixture />);
