import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';

export interface ElectronBuildInputPin {
  version: string;
  headers: {name: string; sha256: string; url: string};
  nodeLib: {name: string; sha256: string; url: string};
}

export type ElectronVersionErrorCode = 'PACKAGE_JSON_INVALID' | 'ELECTRON_VERSION_INVALID' | 'ELECTRON_PIN_UNKNOWN';

export class ElectronVersionError extends Error {
  readonly code: ElectronVersionErrorCode;
  constructor(code: ElectronVersionErrorCode, message: string) {
    super(message);
    this.name = 'ElectronVersionError';
    this.code = code;
  }
}

const exactVersion = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const artifactBase = (version: string) => `https://artifacts.electronjs.org/headers/dist/v${version}`;

// Pin provenance: Electron SHASUMS256.txt published at each artifactBase URL
// below. Keep this record keyed by exact package version so dependency updates
// fail closed until their upstream digests are reviewed.
const pins: Readonly<Record<string, ElectronBuildInputPin>> = Object.freeze({
  '45.5.0': Object.freeze({
    version: '45.5.0',
    headers: Object.freeze({
      name: 'node-v45.5.0-headers.tar.gz',
      sha256: '6b1293280e4edd9a106ca34e22ffeb1c5cadeee5b474c5ac8b180fbf20eac81d',
      url: artifactBase('45.5.0') + '/node-v45.5.0-headers.tar.gz',
    }),
    nodeLib: Object.freeze({
      name: 'win-x64/node.lib',
      sha256: 'c4ba898a42b8e5e37eeecae6e89c9831d59e0e2d9a279b4189fc2b349ac63156',
      url: artifactBase('45.5.0') + '/win-x64/node.lib',
    }),
  }),
  '45.6.1': Object.freeze({
    version: '45.6.1',
    headers: Object.freeze({
      name: 'node-v45.6.1-headers.tar.gz',
      sha256: 'd8770b151d5c252ba2808c19cca3caefc38e862df02bfba6b0b187e932127989',
      url: artifactBase('45.6.1') + '/node-v45.6.1-headers.tar.gz',
    }),
    nodeLib: Object.freeze({
      name: 'win-x64/node.lib',
      sha256: '27dd137ec0edade74bbd9499a6e7927bc07586f32355e262ef2e4b0054c477f5',
      url: artifactBase('45.6.1') + '/win-x64/node.lib',
    }),
  }),
});

function invalidPackage(message: string): never {
  throw new ElectronVersionError('PACKAGE_JSON_INVALID', message);
}

function invalidVersion(): never {
  throw new ElectronVersionError('ELECTRON_VERSION_INVALID', 'package.json devDependencies.electron must be an exact full version such as 45.5.0.');
}

export function readPackageElectronVersion(packageJsonPath = resolve('package.json')): string {
  let text: string;
  try {
    text = readFileSync(packageJsonPath, 'utf8');
  } catch {
    invalidPackage('package.json could not be read.');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    invalidPackage('package.json is not valid JSON.');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) invalidPackage('package.json must contain a JSON object.');
  const devDependencies = (parsed as Record<string, unknown>).devDependencies;
  if (!devDependencies || typeof devDependencies !== 'object' || Array.isArray(devDependencies)) invalidVersion();
  const version = (devDependencies as Record<string, unknown>).electron;
  if (typeof version !== 'string') invalidVersion();
  if (version !== version.trim() || !exactVersion.test(version)) invalidVersion();
  return version;
}

export function electronBuildInputPin(version: string): ElectronBuildInputPin {
  if (version !== version.trim() || !exactVersion.test(version)) invalidVersion();
  const pin = pins[version];
  if (!pin) throw new ElectronVersionError('ELECTRON_PIN_UNKNOWN', `No reviewed Electron build-input pin exists for ${version}.`);
  return {
    version: pin.version,
    headers: {...pin.headers},
    nodeLib: {...pin.nodeLib},
  };
}
