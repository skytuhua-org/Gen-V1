import {resolve} from 'node:path';
import {e2eRepoRoot,e2eViteConfig} from './vite.config';

export default e2eViteConfig({harnessCache:'memory-recovery',port:5816,strictFs:true,
  root:process.env.GEN_MEMORY_MODE?resolve(e2eRepoRoot,'apps/web'):e2eRepoRoot});
