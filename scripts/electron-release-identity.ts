// Single source of truth for the packaged Electron identity. Future Electron
// bumps update this constant and the two pinned input digests in one PR.
// Verified official artifact digests for 45.5.0 are recorded in the #3787 plan.
import {readFileSync} from 'node:fs';

export const PACKAGED_ELECTRON_VERSION='45.5.0';
export const ELECTRON_HEADERS_INPUT={
 name:`node-v${PACKAGED_ELECTRON_VERSION}-headers.tar.gz`,
 sha256:'6b1293280e4edd9a106ca34e22ffeb1c5cadeee5b474c5ac8b180fbf20eac81d',
 bytes:350005
} as const;
export const ELECTRON_NODE_LIB_INPUT={
 name:'win-x64/node.lib',
 sha256:'c4ba898a42b8e5e37eeecae6e89c9831d59e0e2d9a279b4189fc2b349ac63156',
 bytes:1338352
} as const;

export function assertPackagedElectronPin(packageJsonPath:string):void{
 const parsed=JSON.parse(readFileSync(packageJsonPath,'utf8')) as {devDependencies?:Record<string,string>};
 const pin=parsed.devDependencies?.electron;
 if(pin!==PACKAGED_ELECTRON_VERSION)throw Error(`package.json devDependencies.electron must equal ${PACKAGED_ELECTRON_VERSION}, found ${pin??'missing'}`);
}
