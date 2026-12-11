import { HarnessError } from '../contracts/index.ts';
import { CREDENTIAL_PARAMETER } from '../contracts/interactive-control.ts';
import { createSecretRedactor, MIN_TRACKED_SECRET_LENGTH } from './secret-references.ts';

export const CONTROL_PARAMETER_MASK = '•••';
const CONTROL_PARAMETER_MAX_DEPTH = 32;

const wellKnownToken = String.raw`\b(?:sk-(?:proj-|ant-)?[a-zA-Z0-9_-]{16,}|gh[pousr]_[a-zA-Z0-9]{16,}|github_pat_[a-zA-Z0-9_]{16,}|AIza[a-zA-Z0-9_-]{25,}|(?:AKIA|ASIA|ABIA|ACCA)[A-Z0-9]{16}|xox[abposr]-[a-zA-Z0-9-]{10,}|xapp-[0-9]-[a-zA-Z0-9-]{10,}|npm_[a-zA-Z0-9]{36}|hf_[a-zA-Z0-9]{34,})\b`;
const secretAssignment = /(\b(?:api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|client[_-]?secret|password|passwd|secret|authorization)\s*[:=]\s*["']?)[^\s"']{8,}/gi;
const bearerToken = String.raw`\bBearer\s+[a-zA-Z0-9._~+/-]{16,}`;
const jsonWebToken = String.raw`\beyJ[a-zA-Z0-9_-]{8,}\.[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+`;
const urlCredential = String.raw`\b[a-z][a-z0-9+.-]{1,20}://[^\s/:@'"]{1,64}:[^\s/@'"]{8,128}@[^\s/'"]+`;
const privateKey = String.raw`-----BEGIN [A-Z0-9 ]{0,32}PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [A-Z0-9 ]{0,32}PRIVATE KEY(?: BLOCK)?-----|$)`;
const credentialShape = new RegExp([wellKnownToken, bearerToken, jsonWebToken, urlCredential, privateKey].join('|'), 'gi');

const invalid = () => new HarnessError('INVALID_INPUT', 'Control parameters must be bounded acyclic JSON data.');

function redactString(value: string, redactor: ReturnType<typeof createSecretRedactor>): string {
  const shaped = value
    .replace(secretAssignment, `$1${CONTROL_PARAMETER_MASK}`)
    .replace(credentialShape, CONTROL_PARAMETER_MASK);
  return redactor.redact(shaped).text;
}

/** Returns new JSON-shaped parameters with credential-bearing keys and
 * high-confidence credential values masked. Nested plain objects and arrays are
 * handled recursively; cyclic or deeper-than-32 structures are rejected rather
 * than traversed unboundedly. The input object is never mutated. */
export function redactControlParameters(
  parameters: Record<string, unknown>,
  options: { secrets?: Iterable<string> } = {},
): Record<string, unknown> {
  if (!parameters || typeof parameters !== 'object' || Array.isArray(parameters)) throw invalid();
  const rootPrototype = Object.getPrototypeOf(parameters);
  if (rootPrototype !== Object.prototype && rootPrototype !== null) throw invalid();
  const secrets = [...options.secrets ?? []].filter(value => typeof value === 'string' && value.length >= MIN_TRACKED_SECRET_LENGTH);
  const redactor = createSecretRedactor(secrets);
  const ancestry = new WeakSet<object>();

  function transform(value: unknown, key: string | null, depth: number): unknown {
    if (depth > CONTROL_PARAMETER_MAX_DEPTH) throw invalid();
    if (key !== null && CREDENTIAL_PARAMETER.test(key)) return CONTROL_PARAMETER_MASK;
    if (typeof value === 'string') return redactString(value, redactor);
    if (!value || typeof value !== 'object') return value;
    if (ancestry.has(value)) throw invalid();
    ancestry.add(value);
    try {
      if (Array.isArray(value)) return value.map(item => transform(item, null, depth + 1));
      const prototype = Object.getPrototypeOf(value);
      if (prototype !== Object.prototype && prototype !== null) throw invalid();
      const copy = Object.create(prototype) as Record<string, unknown>;
      for (const [childKey, childValue] of Object.entries(value)) {
        Object.defineProperty(copy, childKey, { value: transform(childValue, childKey, depth + 1), enumerable: true, writable: true, configurable: true });
      }
      return copy;
    } finally {
      ancestry.delete(value);
    }
  }

  return transform(parameters, null, 0) as Record<string, unknown>;
}
