import {expect,it} from 'vitest';
import {providerFailure} from '../packages/contracts/provider-failure.ts';

it.each([
 ['usage limit is reached',['rate_limit','API Error: 429 Too Many Requests',"You've hit your limit · resets 3pm",'The usage limit has been reached','insufficient_quota','billing_error']],
 ['sign in again',['authentication_failed','401 Unauthorized','PI_AUTH_REQUIRED Pi subscription authentication is missing','OAuth token has expired. Please run /login','OFFICIAL_SUBSCRIPTION_REQUIRED This connection requires your own Claude subscription']],
 ['not available on the chosen account',['OFFICIAL_MODEL_UNAVAILABLE The selected Claude Code model is not advertised','model_not_found','The model `x` does not exist or you do not have access to it.']],
 ['too long for this model',['prompt is too long: 210000 tokens > 200000 maximum','context_length_exceeded','HERMES_CONTEXT_BYTE_LIMIT The next inference exceeds the admitted prompt byte limit.']],
 ['is overloaded right now',['529 overloaded_error','503 Service Unavailable','server_error']],
 ['could not be reached',['fetch failed','getaddrinfo ENOTFOUND api.anthropic.com','read ECONNRESET']],
 ['could not answer',['unknown','']],
])('says "%s" for what providers report, and stays stable when read again',(sentence,details)=>{
 for(const detail of details){
  const message=providerFailure(detail,'claude-code');
  expect(message,detail).toContain(sentence);expect(providerFailure(message,'claude-code')).toBe(message);
 }
});

it('never repeats provider text',()=>{
 const message=providerFailure('401 invalid api key sk-secret-value for private prompt text','openai');
 expect(message).toBe('ChatGPT / Codex: sign in again in Settings, Accounts, or pick another model.');
});
