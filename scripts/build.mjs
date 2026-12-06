// Runs the independent build steps concurrently instead of serially.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const viteEntry = fileURLToPath(new URL('../node_modules/vite/bin/vite.js', import.meta.url));
const steps = [
  [process.execPath, ['scripts/build-widgets.mjs']],
  [process.execPath, ['scripts/build-plugin-runtime.mjs']],
  [process.execPath, ['scripts/build-plugin-worker.mjs']],
  [process.execPath, [viteEntry, 'build']],
];
const results = await Promise.all(steps.map(([file, args]) => new Promise(resolve => {
  const name = [file, ...args].join(' ');
  const child = spawn(file, args, { stdio: 'inherit' });
  let launchError;
  child.once('error', error => { launchError = error; });
  child.once('close', (status, signal) => resolve({ name, status, signal, launchError }));
})));
const failures = results.filter(result => result.launchError || result.status !== 0);
if (failures.length) {
  for (const { name, status, signal, launchError } of failures) {
    console.error(`build step failed (${launchError?.message ?? signal ?? status}): ${name}`);
  }
  process.exit(1);
}
