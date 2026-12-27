import { HarnessError, type ModelInfo } from "../contracts/index.ts";
import { loadSdk, type PiSdk } from "./sdk.ts";
import type {AgentSession,CreateAgentSessionOptions} from '@earendil-works/pi-coding-agent';
import { SUBSCRIPTION_PROVIDER_IDS, SUBSCRIPTION_OAUTH_PROVIDER_IDS, SUBSCRIPTION_PLAN_PROVIDER_IDS, isSubscriptionProviderId, type SubscriptionProviderId } from '../contracts/connections.ts';
import { isPlanCredential, isPlanProvider, registerPlanKeyProvider } from './plan-keys.ts';
import { createLiteralCredentialStore, isOpenAiEvaluationCredential } from './credentials.ts';
export function thinkingForModel(model:{thinkingLevelMap?:Record<string,unknown>},level?:string|null):CreateAgentSessionOptions['thinkingLevel']{
  if(level===undefined)return undefined;
  if(level===null)return 'medium'; // Explicit Default resets a resumed session; SDK clamps to model capabilities.
  if(!model.thinkingLevelMap||!Object.hasOwn(model.thinkingLevelMap,level)||model.thinkingLevelMap[level]==null)throw new HarnessError('PI_MODEL_UNAVAILABLE','The selected reasoning level is not supported by this model.');
  return level as CreateAgentSessionOptions['thinkingLevel'];
}

type PiStreamFunction=AgentSession['agent']['streamFunction'];

/** Enforce the host output cap at the final provider payload boundary.
 * ChatGPT sign-in intentionally strips max_output_tokens inside the Pi adapter;
 * that shape must fail before any network request rather than stream unbounded. */
export function enforceResponsesMaxOutputTokenCap(stream:PiStreamFunction,maxTokens:number):PiStreamFunction{
  return (model,context,options)=>stream(model,context,{...options,maxTokens,onPayload:async(payload,payloadModel)=>{
    const next=await options?.onPayload?.(payload,payloadModel);
    if(payloadModel.api==='openai-responses'){
      const effective=(next===undefined?payload:next) as {max_output_tokens?:unknown}|undefined;
      const cap=effective?.max_output_tokens;
      if(typeof cap!=='number'||!Number.isFinite(cap)||cap>maxTokens)throw new HarnessError('PI_OUTPUT_CAP_UNSUPPORTED',`The selected provider transport cannot enforce the bounded output cap of ${maxTokens} tokens.`);
    }
    return next;
  }});
}

const SUBSCRIPTION_PROVIDERS = SUBSCRIPTION_PROVIDER_IDS;
const AUTH_HELP = "Subscription authentication is unavailable. Run pnpm agent:login using the same data directory and choose an available OAuth or dedicated plan-key connection, then refresh models. No app-side API billing fallback; provider Extra Usage still applies.";
const CHATGPT_TIER_ORDER = ['astra', 'sol', 'terra', 'luna'] as const;
const CHATGPT_MODEL_PATTERN = /^gpt-(\d+)(?:\.(\d+))?(?:-([a-z0-9-]+))?$/;

function parseChatGptModel(id: string): { major: number; minor: number; tierRank: number } | null {
  const match = CHATGPT_MODEL_PATTERN.exec(id);
  if (!match) return null;
  const major = Number(match[1]);
  const minor = match[2] ? Number(match[2]) : 0;
  const tier = match[3] ?? '';
  const tierIndex = CHATGPT_TIER_ORDER.indexOf(tier as (typeof CHATGPT_TIER_ORDER)[number]);
  return { major, minor, tierRank: tierIndex === -1 ? CHATGPT_TIER_ORDER.length : tierIndex };
}

function sortChatGptModels<T extends { id: string }>(models: readonly T[]): T[] {
  return [...models].sort((left, right) => {
    const a = parseChatGptModel(left.id), b = parseChatGptModel(right.id);
    if (!a && !b) return left.id.localeCompare(right.id);
    if (!a) return 1;
    if (!b) return -1;
    if (a.major !== b.major) return b.major - a.major;
    if (a.minor !== b.minor) return b.minor - a.minor;
    if (a.tierRank !== b.tierRank) return a.tierRank - b.tierRank;
    return left.id.localeCompare(right.id);
  });
}

function openAiCodexPlanModelIds(runtime: SubscriptionRuntime): Set<string> {
  const codex = runtime.getProvider('openai-codex');
  return new Set((codex?.getModels?.() ?? []).map(model => model.id));
}

export async function createSubscriptionRuntime(authPath: string, options: { provider?: SubscriptionProviderId; tolerateUnavailable?: boolean } = {}) {
  const sdk = await loadSdk();
  const credentials = await createLiteralCredentialStore(authPath);
  const stored = new Map(await Promise.all(SUBSCRIPTION_PROVIDERS.filter(id => !options.provider || options.provider === id).map(async id => [id, await credentials.read(id)] as const)));
  const oauth = SUBSCRIPTION_OAUTH_PROVIDER_IDS.filter(id => stored.get(id)?.type === 'oauth');
  const openAiEvaluation = stored.get('openai')?.type === 'api_key' && isOpenAiEvaluationCredential(stored.get('openai')) ? ['openai' as const] : [];
  const plans = SUBSCRIPTION_PLAN_PROVIDER_IDS.filter(id => isPlanCredential(id, stored.get(id)));
  const candidates = [...oauth, ...openAiEvaluation, ...plans], eligible: SubscriptionProviderId[] = [];
  if (!candidates.length) throw new HarnessError("PI_AUTH_REQUIRED", AUTH_HELP);
  const runtime = await sdk.ModelRuntime.create({ authPath, credentials, modelsPath: null, refreshOnCreate: false, allowModelNetwork: false });
  let unavailable: unknown;
  for (const id of candidates) {
    try {
      if (isPlanProvider(id)) await registerPlanKeyProvider(runtime, id, { authPath, readStoredCredential: sdk.readStoredCredential });
      else if (id === 'openai' && openAiEvaluation.includes(id)) {
        const provider = runtime.getProvider(id);
        if (!provider?.auth.apiKey) throw new HarnessError("PI_AUTH_REQUIRED", AUTH_HELP);
        // Eval-only direct-key admission is pinned to the exact stored credential.
        // Replacing the resolver also prevents ambient environment keys or later
        // credential removal from becoming an unintended billing fallback.
        runtime.registerNativeProvider({ ...provider, auth: { apiKey: {
          name: 'OpenAI evaluation API key',
          async login() { throw new HarnessError('PI_AUTH_REQUIRED', AUTH_HELP); },
          async check({ credential }: { credential?: unknown }) {
            const storedCredential = await credentials.read('openai');
            return isOpenAiEvaluationCredential(storedCredential) && isOpenAiEvaluationCredential(credential) && storedCredential.key === credential.key
              ? { type: 'api_key' as const, source: 'Explicit OpenAI evaluation credential' } : undefined;
          },
          async resolve({ credential }: { credential?: unknown }) {
            const storedCredential = await credentials.read('openai');
            return isOpenAiEvaluationCredential(storedCredential) && isOpenAiEvaluationCredential(credential) && storedCredential.key === credential.key
              ? { auth: { apiKey: storedCredential.key }, source: 'Explicit OpenAI evaluation credential' } : undefined;
          },
        } } });
      }
      else {
        const provider = runtime.getProvider(id);
        if (!provider?.auth.oauth?.isSubscription) throw new HarnessError("PI_AUTH_REQUIRED", AUTH_HELP);
        // Remove API-key resolution itself, so lost/expired OAuth cannot switch billing modes.
        if (id === 'openai' || id === 'openai-codex') {
          // ChatGPT OAuth tokens reach only the Codex plan catalog; read it from the SDK at runtime.
          const planIds = id === 'openai' ? openAiCodexPlanModelIds(runtime) : undefined;
          const baseFilterModels = provider.filterModels;
          const baseFilterAllModels = provider.filterAllModels;
          const restrictAndSort = <T extends { id: string }>(models: readonly T[]): T[] =>
            sortChatGptModels(planIds ? models.filter(model => planIds.has(model.id)) : models);
          runtime.registerNativeProvider({
            ...provider,
            auth: { oauth: provider.auth.oauth },
            filterModels: (models, credential) => restrictAndSort(baseFilterModels ? baseFilterModels(models, credential) : models),
            filterAllModels: (models, credential) => restrictAndSort(baseFilterAllModels ? baseFilterAllModels(models, credential) : models),
          });
        } else {
          runtime.registerNativeProvider({ ...provider, auth: { oauth: provider.auth.oauth } });
        }
      }
      eligible.push(id);
    } catch (error) { if (!options.tolerateUnavailable) throw error; unavailable ??= error; }
  }
  if (!eligible.length) throw unavailable ?? new HarnessError("PI_AUTH_REQUIRED", AUTH_HELP);
  return { sdk, runtime, eligible, storedOpenAiEvaluation: openAiEvaluation.length === 1 };
}

export async function subscriptionModels(authPath: string,provider?:SubscriptionProviderId): Promise<ModelInfo[]> {
  const { runtime, eligible } = await createSubscriptionRuntime(authPath, { tolerateUnavailable: true,provider });
  const result: ModelInfo[] = [];
  let unavailable: unknown;
  for (const provider of eligible) {
    try {
      const models = await runtime.getAvailable(provider);
      for (const model of models) result.push({ id: `${model.provider}/${model.id}`, provider: model.provider, name: model.name,
        thinkingLevels: model.thinkingLevelMap ? Object.entries(model.thinkingLevelMap).filter(([, value]) => value !== null).map(([key]) => key) : undefined });
    } catch (error) { unavailable ??= error; }
  }
  if (!result.length) throw unavailable ?? new HarnessError("PI_AUTH_REQUIRED", AUTH_HELP);
  return result;
}

export async function selectSubscriptionModel(authPath: string, modelId: string) {
  const slash = modelId.indexOf("/");
  const provider = modelId.slice(0, slash), id = modelId.slice(slash + 1);
  if (slash < 1 || !isSubscriptionProviderId(provider)) throw new HarnessError("PI_MODEL_UNAVAILABLE", `The selected subscription model is unavailable. ${AUTH_HELP}`);
  const { sdk, runtime, eligible, storedOpenAiEvaluation } = await createSubscriptionRuntime(authPath, { provider });
  if (!eligible.includes(provider)) throw new HarnessError("PI_MODEL_UNAVAILABLE", `The selected subscription model is unavailable. ${AUTH_HELP}`);
  const model = runtime.getModel(provider, id);
  if (!model) throw new HarnessError("PI_MODEL_UNAVAILABLE", "The selected model is not in the installed Pi SDK catalog. Refresh the model list and select an available subscription model.");
  const auth = await runtime.checkAuth(provider);
  const expected = isPlanProvider(provider) || (provider === 'openai' && storedOpenAiEvaluation) ? 'api_key' : 'oauth';
  if (auth?.type !== expected) throw new HarnessError("PI_AUTH_REQUIRED", AUTH_HELP);
  const available = await runtime.getAvailable(provider);
  if (!available.some(candidate => candidate.provider === provider && candidate.id === id)) {
    throw new HarnessError(
      "PI_MODEL_UNAVAILABLE",
      provider === 'openai' && !storedOpenAiEvaluation
        ? `The selected model (${provider}/${id}) is not available with a ChatGPT sign-in. Refresh models and choose an available ChatGPT model.`
        : "The selected model is unavailable for this subscription account. Refresh models and choose an available model.",
    );
  }
  return { sdk, runtime, model };
}

export type SubscriptionRuntime = Awaited<ReturnType<PiSdk["ModelRuntime"]["create"]>>;
