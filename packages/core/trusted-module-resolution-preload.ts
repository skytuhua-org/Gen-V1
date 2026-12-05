import {fileURLToPath} from 'node:url';
import {installTrustedModuleResolution} from './trusted-module-resolution.ts';

// Loaded with `--import` after tsx and before the host entry, so every later resolution on this thread is confined.
installTrustedModuleResolution(fileURLToPath(new URL('../..', import.meta.url)));
