/** Public connection capabilities only. Never include account identifiers or credentials. */
export const SUBSCRIPTION_OAUTH_PROVIDER_IDS = ['openai', 'openai-codex', 'github-copilot', 'xai'] as const;
export const SUBSCRIPTION_PLAN_PROVIDER_IDS = ['kimi-coding', 'opencode-go'] as const;
export type SubscriptionOAuthProviderId = typeof SUBSCRIPTION_OAUTH_PROVIDER_IDS[number];
export type SubscriptionPlanProviderId = typeof SUBSCRIPTION_PLAN_PROVIDER_IDS[number];
export const SUBSCRIPTION_PROVIDER_IDS = [...SUBSCRIPTION_OAUTH_PROVIDER_IDS, ...SUBSCRIPTION_PLAN_PROVIDER_IDS] as const;
export type SubscriptionProviderId = typeof SUBSCRIPTION_PROVIDER_IDS[number];
export function isSubscriptionProviderId(value: unknown): value is SubscriptionProviderId {
  return typeof value === 'string' && SUBSCRIPTION_PROVIDER_IDS.some(id => id === value);
}
export function isSubscriptionOAuthProviderId(value: unknown): value is SubscriptionOAuthProviderId {
  return typeof value === 'string' && SUBSCRIPTION_OAUTH_PROVIDER_IDS.some(id => id === value);
}
export const OFFICIAL_RUNTIME_PROVIDER_IDS = ['claude-code', 'gemini-cli', 'cursor-sdk', 'local-openai'] as const;
export type OfficialRuntimeProviderId = typeof OFFICIAL_RUNTIME_PROVIDER_IDS[number];
export function isOfficialRuntimeProviderId(value: unknown): value is OfficialRuntimeProviderId {
  return typeof value === 'string' && OFFICIAL_RUNTIME_PROVIDER_IDS.some(id => id === value);
}
export type ConnectionProviderId = SubscriptionProviderId | OfficialRuntimeProviderId;
export function isConnectionProviderId(value: unknown): value is ConnectionProviderId {
  return (isSubscriptionProviderId(value) || isOfficialRuntimeProviderId(value)) && SUBSCRIPTION_CONNECTIONS.some(row => row.id === value && row.status === 'available');
}

export interface SubscriptionConnection {
  id: string;
  label: string;
  status: 'available' | 'runtime-pending' | 'plan-key-pending' | 'unavailable';
  method: 'oauth' | 'official-runtime' | 'plan-key' | 'unavailable';
  description: string;
  sources: readonly string[];
}

/** Available means the integration exists, not that this installation is signed in. */
export const SUBSCRIPTION_CONNECTIONS: readonly SubscriptionConnection[] = [
  {
    id: 'openai', label: 'ChatGPT / Codex', status: 'available', method: 'oauth',
    description: 'Sign in with your ChatGPT account. It uses your plan, never an API key. Then pick one of the models your plan includes.',
    sources: ['https://github.com/earendil-works/pi/blob/v1.4.0/packages/ai/src/providers/openai.ts'],
  },
  {
    id: 'openai-codex', label: 'ChatGPT / Codex (legacy)', status: 'available', method: 'oauth',
    description: 'The old ChatGPT connection, for chats that already use it. For a new one, use ChatGPT / Codex.',
    sources: ['https://github.com/earendil-works/pi/blob/v1.4.0/packages/ai/src/providers/openai-codex.ts'],
  },
  {
    id: 'github-copilot', label: 'GitHub Copilot', status: 'available', method: 'oauth',
    description: 'Sign in with a code on GitHub.com. Your account decides which models you can use. Budgets and extra-usage settings at GitHub still apply. GitHub Enterprise addresses are not supported here.',
    sources: ['https://github.com/earendil-works/pi/blob/v1.4.0/packages/ai/src/providers/github-copilot.ts', 'https://docs.github.com/en/billing/how-tos/set-up-budgets'],
  },
  {
    id: 'xai', label: 'xAI / Grok', status: 'available', method: 'oauth',
    description: 'Sign in with a code, using SuperGrok or an X plan that includes Grok. Your plan decides what you can use. Usage limits and extra-usage settings at xAI still apply.',
    sources: ['https://github.com/earendil-works/pi/blob/v1.4.0/packages/ai/src/providers/xai.ts', 'https://opencode.ai/docs/providers/#xai'],
  },
  {
    id: 'claude-code', label: 'Claude', status: 'available', method: 'official-runtime',
    description: 'Runs the official Claude Code program. You sign in there with your own Claude plan; Gen V1 never sees your password or key. Your plan decides which models you can use.',
    sources: ['https://code.claude.com/docs/en/legal-and-compliance#authentication-and-credential-use'],
  },
  {
    id: 'gemini-cli', label: 'Gemini', status: 'available', method: 'official-runtime',
    description: 'Runs the official Gemini program. You sign in with your Google account, separately from other apps. It never bills an API key.',
    sources: ['https://geminicli.com/docs/get-started/authentication/', 'https://github.com/earendil-works/pi/blob/v1.4.0/packages/ai/src/providers/google.ts'],
  },
  {
    id: 'cursor-sdk', label: 'Cursor', status: 'available', method: 'official-runtime',
    description: 'Early version. You sign in to Cursor in your browser and use your Cursor plan. Cursor does not tell us your plan or what is left of it. Usage limits and extra-usage settings at Cursor still apply.',
    sources: ['https://cursor.com/docs/sdk/typescript'],
  },
  {
    id: 'local-openai', label: 'Local OpenAI-compatible', status: 'available', method: 'official-runtime',
    description: 'Uses a model server you start on this computer, such as Ollama or llama.cpp. No account or key is sent, and it costs nothing.',
    sources: ['https://github.com/ggml-org/llama.cpp/tree/master/tools/server', 'https://ollama.readthedocs.io/en/openai/'],
  },
  {
    id: 'kimi-coding', label: 'Kimi Code', status: 'available', method: 'plan-key',
    description: 'Connect with the key of your Kimi Code membership, for your own coding. Extra Usage settings at Kimi still apply. It never bills a Moonshot account.',
    sources: ['https://www.kimi.com/en/help/kimi-code/membership-guide'],
  },
  {
    id: 'opencode-go', label: 'OpenCode Go', status: 'available', method: 'plan-key',
    description: 'Connect with the key of your Go workspace. If Extra Usage is on at OpenCode, it may use your Console balance. It never switches to OpenCode Zen.',
    sources: ['https://opencode.ai/v2/docs/console/go/', 'https://opencode.ai/v2/docs/console/harnesses'],
  },
  {
    id: 'opencode', label: 'OpenCode runtime', status: 'runtime-pending', method: 'official-runtime',
    description: 'OpenCode is also an agent application with its own provider connections. Integrating that runtime is separate from an OpenCode Go subscription.',
    sources: ['https://opencode.ai/docs/acp/', 'https://opencode.ai/docs/providers/'],
  },
  {
    id: 'meta', label: 'Meta / Muse', status: 'unavailable', method: 'unavailable',
    description: 'The installed SDK includes a subscription adapter, but its account entitlement and third-party integration requirements have not been verified for this harness.',
    sources: ['https://github.com/earendil-works/pi/blob/v1.4.0/packages/ai/src/providers/meta.ts'],
  },
];
