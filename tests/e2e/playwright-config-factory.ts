import { defineConfig, type PlaywrightTestConfig, type ReporterDescription } from '@playwright/test';
import { resolve } from 'node:path';

type Config = PlaywrightTestConfig;
type Use = NonNullable<Config['use']>;

type OutputOptions = {
  dir: string;
  dirEnv?: string;
  jsonEnv?: string;
};

type WebServerOptions = {
  viteConfig: string;
  port: number;
  externalEnv?: string;
  timeoutCommand?: boolean;
};

type E2eConfigOptions = {
  testMatch?: Config['testMatch'];
  projects?: Config['projects'];
  timeout?: number;
  expectTimeout?: number;
  output: OutputOptions;
  reporter?: Config['reporter'];
  use: Use;
  webServer: WebServerOptions;
};

export function e2ePlaywrightConfig(options: E2eConfigOptions) {
  const { output, webServer } = options;
  const outputDir = output.dirEnv ? process.env[output.dirEnv] ?? output.dir : output.dir;
  const reporter: Config['reporter'] = output.jsonEnv
    ? [['list'], ['json', { outputFile: process.env[output.jsonEnv] ?? `${output.dir}/results.json` }]] as ReporterDescription[]
    : options.reporter;
  const prefix = webServer.timeoutCommand && process.platform !== 'win32' ? 'exec timeout --kill-after=5s 300s ' : '';
  return defineConfig({
    testDir: '.',
    ...(options.projects ? { projects: options.projects } : { testMatch: options.testMatch }),
    workers: 1,
    timeout: options.timeout ?? 30_000,
    expect: { timeout: options.expectTimeout ?? 3_500 },
    outputDir,
    ...(reporter ? { reporter } : {}),
    use: options.use,
    webServer: webServer.externalEnv && process.env[webServer.externalEnv] === '1' ? undefined : {
      command: `${prefix}pnpm exec vite --config tests/e2e/${webServer.viteConfig}.vite.config.ts --host 127.0.0.1 --port ${webServer.port} --strictPort`,
      cwd: resolve(import.meta.dirname, '../..'),
      url: `http://127.0.0.1:${webServer.port}`,
      reuseExistingServer: false,
    },
  });
}
