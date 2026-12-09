import {fileURLToPath} from 'node:url';
import {electronBuildInputPin,readPackageElectronVersion,type ElectronBuildInputPin} from './electron-version.ts';

export const repositoryPackageJsonPath=fileURLToPath(new URL('../package.json',import.meta.url));

export function packagedElectronBuildInput(packageJsonPath=repositoryPackageJsonPath):ElectronBuildInputPin{
 return electronBuildInputPin(readPackageElectronVersion(packageJsonPath));
}

const packagedInput=packagedElectronBuildInput();
export const PACKAGED_ELECTRON_VERSION=packagedInput.version;
export const ELECTRON_HEADERS_INPUT=Object.freeze({...packagedInput.headers});
export const ELECTRON_NODE_LIB_INPUT=Object.freeze({...packagedInput.nodeLib});

export function assertPackagedElectronPin(packageJsonPath=repositoryPackageJsonPath):ElectronBuildInputPin{
 return packagedElectronBuildInput(packageJsonPath);
}
