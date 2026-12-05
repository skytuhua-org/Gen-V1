import type {ModelInfo, RuntimeAdapter, RuntimeCallbacks, StartRun} from '../../packages/contracts/index.ts';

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

export function recordingRuntime(options: {modelName?: string; models?: ModelInfo[]} = {}) {
  const starts: StartRun[] = [], followUps: StartRun[] = [];
  const models = options.models ?? [{id: 'test/model', provider: 'test', name: options.modelName ?? 'Test'}];
  let callbacks!: RuntimeCallbacks;
  const runtime: RuntimeAdapter = {
    configure: value => { callbacks = value; },
    models: async () => models,
    start: async input => { starts.push(input); }, followUp: async input => { followUps.push(input); },
    cancel: async () => {}, compact: async () => {}, history: async () => [], dispose: async () => {},
  };
  return {runtime, starts, followUps, callbacks: () => callbacks};
}
