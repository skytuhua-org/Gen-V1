import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { readPackageElectronVersion } from './electron-version.ts';

/** Single provenance point for release-facing versions. Every packaging,
 * proof and build script must read the root package version and the required
 * Electron version through these helpers rather than parsing package.json ad
 * hoc, so a malformed or ranged dependency fails closed in exactly one place
 * (#3786 T03). */
const exactReleaseVersion = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

export function rootPackageVersion(root = resolve('.')): string {
  let text: string;
  try {
    text = readFileSync(resolve(root, 'package.json'), 'utf8');
  } catch {
    throw Error('Root package.json could not be read for the release version.');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw Error('Root package.json is not valid JSON.');
  }
  const version = (parsed as { version?: unknown }).version;
  if (typeof version !== 'string' || !exactReleaseVersion.test(version)) throw Error('Root package.json version must be an exact semver release version.');
  return version;
}

/** Exact Electron version required by the root manifest. Ranges or missing
 * entries throw inside readPackageElectronVersion — packaging must never
 * silently float to a different runtime than the pinned digests cover. */
export function requiredElectronVersion(root = resolve('.')): string {
  return readPackageElectronVersion(resolve(root, 'package.json'));
}
