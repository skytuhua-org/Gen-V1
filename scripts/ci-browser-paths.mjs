import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const isSha = value => typeof value === 'string' && /^[0-9a-f]{40}$/.test(value);
const validPath = value => typeof value === 'string' && !/[\\\x00-\x1f]/.test(value)
  && value.split('/').every(part => part && part !== '.' && part !== '..');
const statuses = new Set(['added', 'removed', 'modified', 'renamed', 'copied', 'changed', 'unchanged']);

function affectsBrowser(path) {
  // packages/core is imported directly by both split-browser tests and transitively
  // by the server the browser lanes boot; the split tests at the tests/ root are
  // executed by the Browser job itself, and the shared setup action shapes every lane.
  return /^(?:apps\/(?:web|desktop|server)|packages\/(?:ui-shell|widgets|contracts|core)|tests\/(?:e2e|browser|fixtures?)|fixtures?)\//i.test(path)
    || /^tests\/split-[^/]*\.test\.ts$/i.test(path)
    || (/^tests\//i.test(path) && /[-_/.]fixtures?(?:[-_/.]|$)/i.test(path))
    || /^(?:package\.json|pnpm-(?:lock|workspace)\.yaml|\.npmrc|\.nvmrc|vite\.config\.[cm]?[jt]s|playwright\.config\.[cm]?[jt]s|scripts\/(?:build\.mjs|build-widgets\.mjs|build-plugin-runtime\.mjs|build-plugin-worker\.mjs|test-browser\.ts|browser-suites\.ts|ci-browser-paths\.mjs)|\.github\/actions\/setup\/action\.yml|\.github\/workflows\/ci\.yml)$/i.test(path);
}

function affectsAgentsEvidence(path) {
  // The evidence fixture also loads the full App, including its shared package graph.
  return /^(?:apps\/web|packages|third-party\/vespin|patches|\.github\/actions\/setup)\//.test(path)
    || /^tests\/e2e\/(?:agents-workspace[^/]*|vite\.config\.ts)$/.test(path)
    || /^(?:package\.json|pnpm-(?:lock|workspace)\.yaml|\.npmrc|\.nvmrc|vite\.config\.ts|tsconfig[^/]*\.json|scripts\/ci-browser-paths\.mjs|\.github\/workflows\/agents-ui-evidence\.yml)$/.test(path);
}

export function classifyBrowserComparison(base, comparison, scope) {
  const affectsPath = scope === 'agents-ui-evidence' ? affectsAgentsEvidence : affectsBrowser;
  const files = comparison?.files;
  // GitHub's Compare API includes changed files on the first page only and caps them at 300.
  if (!isSha(base) || comparison?.base_commit?.sha !== base || !isSha(comparison?.merge_base_commit?.sha)
    || !Array.isArray(files) || files.length >= 300) return 'uncertain';
  if (files.some(file => !validPath(file?.filename) || !statuses.has(file.status)
    || ((file.status === 'renamed' || file.status === 'copied' || file.previous_filename !== undefined) && !validPath(file.previous_filename)))) return 'uncertain';
  return files.some(file => affectsPath(file.filename) || (file.previous_filename && affectsPath(file.previous_filename))) ? 'matched' : 'unaffected';
}

export async function detectBrowserPaths({ api = 'https://api.github.com', repository, base, head, token, scope, request = fetch }) {
  if (typeof repository !== 'string' || !/^[\w.-]+\/[\w.-]+$/.test(repository) || !isSha(base) || !isSha(head)) return 'uncertain';
  try {
    const response = await request(api + '/repos/' + repository + '/compare/' + base + '...' + head + '?per_page=1', {
      headers: { accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', ...(token ? { authorization: 'Bearer ' + token } : {}) },
      redirect: 'error',
      signal: AbortSignal.timeout(30_000),
    });
    return response.ok ? classifyBrowserComparison(base, await response.json(), scope) : 'uncertain';
  } catch {
    return 'uncertain';
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { GITHUB_API_URL: api, GITHUB_REPOSITORY: repository, PR_BASE_SHA: base, PR_HEAD_SHA: head, GITHUB_TOKEN: token, GITHUB_OUTPUT: output } = process.env;
  const decision = await detectBrowserPaths({ api, repository, base, head, token, scope: process.argv[2] });
  console.log('Browser test path decision: ' + decision);
  if (output) appendFileSync(output, 'skip=' + (decision === 'unaffected') + '\n');
}
