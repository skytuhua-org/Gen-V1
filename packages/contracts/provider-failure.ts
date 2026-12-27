import {SUBSCRIPTION_CONNECTIONS} from './connections.ts';

/** Provider text only picks one of these sentences. It can hold prompts or credentials, so it is never shown or stored.
 * Reading one of our own sentences again gives the same sentence. */
const reasons:readonly (readonly [RegExp,(provider:string)=>string])[]=[
 [/context.{0,20}(?:length|window|limit)|(?:prompt|input|chat) is too long|too long for this model|too many (?:input )?tokens|CONTEXT_BYTE_LIMIT/i,()=>'This chat is too long for this model. Compact it, or pick a model with a larger context.'],
 [/usage limit|rate.?limit|limit (?:reached|exceeded)|quota|too many requests|\b429\b|billing (?:hard )?limit|billing_error|out of credits|insufficient (?:credit|balance|quota)|hit your limit/i,provider=>`${provider}: the usage limit is reached. Wait for it to reset, or pick another model or account.`],
 [/model.{0,40}(?:not.?found|not available|unavailable|does not exist|not supported|not advertised)|MODEL_UNAVAILABLE|unknown model|no access to.{0,20}model/i,provider=>`${provider}: this model is not available on the chosen account. Pick another one.`],
 [/\b40[13]\b|unauthori[sz]ed|forbidden|authenticat|AUTH_REQUIRED|SUBSCRIPTION_REQUIRED|sign in again|not (?:logged|signed) in|(?:log|sign).?in (?:required|expired)|(?:token|session|credential|login)s?.{0,20}(?:expired|invalid|revoked)|(?:expired|invalid|revoked).{0,20}(?:token|session|credential|api key)/i,provider=>`${provider}: sign in again in Settings, Accounts, or pick another model.`],
 [/overloaded|\b5(?:00|02|03|04|29)\b|server.?error|temporarily unavailable|service unavailable/i,provider=>`${provider} is overloaded right now. Try again in a moment, or pick another model.`],
 [/ENOTFOUND|ECONN|ETIMEDOUT|EAI_AGAIN|fetch failed|network|socket hang up|could not be reached|timed? ?out/i,provider=>`${provider} could not be reached. Check your internet connection and try again.`],
];
export function providerFailure(detail:string,providerId:string):string {
 const provider=SUBSCRIPTION_CONNECTIONS.find(connection=>connection.id===providerId)?.label??'The model';
 return reasons.find(([pattern])=>pattern.test(detail))?.[1](provider)??`${provider} could not answer. Try again, or pick another model.`;
}
