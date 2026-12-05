import type {RuntimeAdapter, RuntimeCallbacks, StartRun} from '../../packages/contracts/index.ts';

export function syntheticRuntime() {
  const runs: StartRun[] = [];
  let callbacks!: RuntimeCallbacks;
  const runtime: RuntimeAdapter = {
    configure: value => { callbacks = value; },
    models: async () => [{ id: 'test/model', provider: 'test', name: 'Synthetic model' }],
    start: async run => { runs.push(run); }, followUp: async run => { runs.push(run); },
    cancel: async () => {}, compact: async () => {}, history: async () => [], dispose: async () => {},
  };
  return { runtime, runs, events: () => callbacks };
}
