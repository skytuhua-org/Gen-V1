import { useState } from 'react';
import { renderFixture } from './fixture-render';
import { ComposerToolbar } from '../../apps/web/src/ComposerToolbar';
import { ModelPicker } from '../../apps/web/src/ModelPicker';
import type { ModelInfo } from '../../packages/contracts';
import '../../apps/web/src/styles.css';
declare global { interface Window { modelComposerCalls: unknown[] } }
const models: ModelInfo[] = [
  { id: 'openai/sol', provider: 'openai', name: 'GPT-6.1 Sol', thinkingLevels: ['low', 'high', 'ultra'] },
  { id: 'openai/terra', provider: 'openai', name: 'GPT-6.1 Terra', thinkingLevels: ['medium', 'max'] },
  { id: 'claude-code/sonnet', provider: 'claude-code', name: 'Claude Sonnet' },
];
const calls: unknown[] = [];
Object.assign(window, { modelComposerCalls: calls });
function Fixture() {
  const [model, setModel] = useState('openai/sol');
  const [effort, setEffort] = useState('ultra');
  const [plan, setPlan] = useState(false);
  const [locked, setLocked] = useState(false);
  if (new URLSearchParams(location.search).has('standalone')) {
    return <main style={{ height: '100dvh', display: 'flex', alignItems: 'flex-end', justifyContent: 'center', padding: 24 }}>
      <ModelPicker models={models} modelId={model} onChange={id => { calls.push(['model', id]); setModel(id); }} />
    </main>;
  }
  return <main style={{ height: '100dvh', display: 'flex', alignItems: 'flex-end', justifyContent: 'center', padding: '20px 12px' }}>
    <button style={{ position: 'absolute', top: 20 }} onClick={() => setLocked(value => !value)}>Toggle working</button>
    <section className="composer" style={{ width: 'min(100%,760px)', padding: 12 }}>
      <textarea aria-label="Fixture draft" defaultValue="Retain my draft" style={{ width: '100%' }} />
      <ComposerToolbar
        models={models}
        modelId={model}
        thinkingLevel={effort}
        onModelChange={id => { calls.push(['model', id]); setModel(id); }}
        onThinkingChange={level => { calls.push(['effort', level]); setEffort(level); }}
        planMode={plan}
        onPlanModeChange={next => { calls.push(['plan', next]); setPlan(next); }}
        onAttach={() => { calls.push(['attach']); }}
        onTranscript={() => {}}
        working={locked}
      />
    </section>
  </main>;
}
renderFixture(Fixture);
