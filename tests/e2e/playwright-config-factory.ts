import { defineConfig, type PlaywrightTestConfig, type ReporterDescription } from '@playwright/test';
import { isAbsolute, relative, resolve, sep } from 'node:path';

type Config = PlaywrightTestConfig;
type Use = NonNullable<Config['use']>;

type OutputOptions = {
  dir: string;
  dirEnv?: string;
  jsonEnv?: string;
};

type WebServerOptions = {
  viteConfig?: string;
  viteConfigFile?: string;
  port: number;
  externalEnv?: string;
  timeoutCommand?: boolean;
  configLoader?: boolean;
  includeHost?: boolean;
  urlPath?: string;
  command?: string;
  serverTimeout?: number;
  env?: Record<string, string>;
  stdout?: 'pipe' | 'ignore';
  cwd?: string;
};

type E2eConfigOptions = {
  testMatch?: Config['testMatch'];
  projects?: Config['projects'];
  grep?: Config['grep'];
  globalSetup?: Config['globalSetup'];
  workers?: Config['workers'];
  fullyParallel?: Config['fullyParallel'];
  timeout?: number;
  expectTimeout?: number | null;
  output: OutputOptions;
  reporter?: Config['reporter'];
  use: Use;
  webServer?: WebServerOptions;
};

export function e2ePlaywrightConfig(options: E2eConfigOptions) {
  const { output, webServer } = options;
  const outputOverride = output.dirEnv ? process.env[output.dirEnv] : undefined;
  if (outputOverride !== undefined && outputOverride.trim() === '') throw new Error(`${output.dirEnv} must name a non-blank Playwright output directory.`);
  const rawOutputDir = outputOverride ?? output.dir;
  // Resolve beneath the config directory so consumers importing the config
  // (e.g. the output-boundary contract test) observe the same absolute path
  // Playwright computes at runtime.
  const configDir = resolve(import.meta.dirname);
  const outputDir = resolve(configDir, rawOutputDir);
  const comparePath = (path: string) => process.platform === 'win32' ? path.toLowerCase() : path;
  const outputToConfig = relative(comparePath(outputDir), comparePath(configDir));
  const outsideOutput = outputToConfig === '..' || outputToConfig.startsWith('..' + sep) || isAbsolute(outputToConfig);
  if (!outsideOutput) throw new Error('The Playwright output directory must not contain the e2e config and test source directory.');
  const reporter: Config['reporter'] = output.jsonEnv
    ? [['list'], ['json', { outputFile: process.env[output.jsonEnv] ?? `${output.dir}/results.json` }]] as ReporterDescription[]
    : options.reporter;
  const prefix = webServer?.timeoutCommand && process.platform !== 'win32' ? 'exec timeout --kill-after=5s 300s ' : '';
  const server = webServer && {
    command: webServer.command ?? `${prefix}${[
      'pnpm exec vite',
      webServer.viteConfigFile ? `--config tests/e2e/${webServer.viteConfigFile}` : webServer.viteConfig ? `--config tests/e2e/${webServer.viteConfig}.vite.config.ts` : '',
      webServer.configLoader ? '--configLoader runner' : '',
      webServer.includeHost === false ? '' : '--host 127.0.0.1',
      `--port ${webServer.port} --strictPort`,
    ].filter(Boolean).join(' ')}`,
    cwd: webServer.cwd ?? resolve(import.meta.dirname, '../..'),
    url: `http://127.0.0.1:${webServer.port}${webServer.urlPath ?? ''}`,
    reuseExistingServer: false,
    ...(webServer.env ? { env: webServer.env } : {}),
    ...(webServer.stdout ? { stdout: webServer.stdout } : {}),
    ...(webServer.serverTimeout ? { timeout: webServer.serverTimeout } : {}),
  };
  return defineConfig({
    testDir: '.',
    ...(options.projects ? { projects: options.projects } : { testMatch: options.testMatch }),
    ...(options.grep ? { grep: options.grep } : {}),
    ...(options.globalSetup ? { globalSetup: options.globalSetup } : {}),
    workers: options.workers ?? 1,
    ...(options.fullyParallel !== undefined ? { fullyParallel: options.fullyParallel } : {}),
    timeout: options.timeout ?? 30_000,
    ...(options.expectTimeout === null ? {} : { expect: { timeout: options.expectTimeout ?? 3_500 } }),
    outputDir,
    ...(reporter ? { reporter } : {}),
    use: options.use,
    ...(webServer ? { webServer: webServer.externalEnv && process.env[webServer.externalEnv] === '1' ? undefined : server } : {}),
  });
}
