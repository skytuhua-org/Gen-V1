const wellKnownToken = String.raw`\b(?:sk-(?:proj-|ant-)?[a-zA-Z0-9_-]{16,}|gh[pousr]_[a-zA-Z0-9]{16,}|github_pat_[a-zA-Z0-9_]{16,}|AIza[a-zA-Z0-9_-]{25,}|(?:AKIA|ASIA|ABIA|ACCA)[A-Z0-9]{16}|glpat-[a-zA-Z0-9_-]{20,}|xox[abposr]-[a-zA-Z0-9-]{10,}|xapp-[0-9]-[a-zA-Z0-9-]{10,}|(?:sk|rk)_live_[a-zA-Z0-9]{20,}|npm_[a-zA-Z0-9]{36}|hf_[a-zA-Z0-9]{34,}|SG\.[a-zA-Z0-9_-]{22}\.[a-zA-Z0-9_-]{43}|hvs\.[a-zA-Z0-9_-]{24,}|do[por]_v1_[a-f0-9]{64}|dapi[a-f0-9]{32}(?:-[0-9])?)\b`;
const slackWebhook = String.raw`https://hooks\.slack\.com/services/T[A-Z0-9]+/B[A-Z0-9]+/[a-zA-Z0-9]{20,}`;
const secretAssignment = String.raw`\b(?:api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|token|client[_-]?secret|password|passwd|secret|authorization)\s*[:=]\s*["']?[^\s"']{8,}`;
const bearerToken = String.raw`\bBearer\s+[a-zA-Z0-9._~+/-]{16,}`;
const jsonWebToken = String.raw`\beyJ[a-zA-Z0-9_-]{8,}\.[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+`;
const awsSecretAssignment = String.raw`\baws[a-z0-9_ -]{0,20}(?:secret|private)[a-z0-9_ -]{0,20}["'=:\s]+[a-zA-Z0-9/+=]{40}`;
const urlCredential = String.raw`\b[a-z][a-z0-9+.-]{1,20}://[^\s/:@'"]{1,64}:[^\s/@'"]{6,128}@[^\s/'"]+`;
const credential = new RegExp([wellKnownToken, slackWebhook, secretAssignment, bearerToken, jsonWebToken, awsSecretAssignment, urlCredential].join('|'), 'i');
const privateKeyHeader = /-----BEGIN [A-Z ]*PRIVATE KEY-----/i;
const privateKeyBlock = new RegExp(privateKeyHeader.source + String.raw`[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)`, 'gi');
const allCredentials = new RegExp(credential.source, 'gi');

/** Screens for known credential shapes before publication. */
export function memoryContainsSecret(text: string): boolean {
  return credential.test(text) || privateKeyHeader.test(text);
}

export function redactMemorySecrets(text: string): string {
  return text.replace(privateKeyBlock, '[redacted private key]').replace(allCredentials, '[redacted credential]');
}
