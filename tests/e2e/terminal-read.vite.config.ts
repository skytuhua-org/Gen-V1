import {e2eViteConfig} from './vite.config';

export default e2eViteConfig({harnessCache:'terminal-read',port:5814,strictFs:true,useRepoRoot:true});
