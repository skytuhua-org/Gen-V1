import {defineConfig} from '@playwright/test';
import {resolve} from 'node:path';
// Local Windows verification override: the shared 5525 port may be owned by a sibling
// session; the shipped config's `exec timeout` webServer is Unix-only. Scratch only.
export default defineConfig({testDir:'.',testMatch:'file-checkpoints.spec.ts',workers:1,timeout:20000,
  outputDir:resolve('test-results/file-checkpoints-local'),
  use:{baseURL:'http://127.0.0.1:5526',browserName:'chromium',viewport:{width:1440,height:1000},trace:'retain-on-failure'},
  webServer:undefined,
});
