import {expect,it} from 'vitest';
import {githubDeviceAllowed} from '../apps/desktop/github-device-policy.ts';
import type {DesktopSurface} from '../packages/desktop-contract/index.ts';

it('allows the fixed device action from the main window',()=>{
 expect(githubDeviceAllowed({kind:'main'})).toBe(true);
});

it.each([
 {kind:'thread',threadId:'thread'},
 {kind:'workspace',tab:'pull-request'},{kind:'workspace',tab:'linked-pull-requests'},
 {kind:'browser',browserId:'browser'},{kind:'plugin',pluginId:'company',scopeId:'company',surfaceId:'workspace'},
 {kind:'artifact',threadId:'thread',artifactId:'artifact'},{kind:'workspace',tab:'files'},
 {kind:'plan',threadId:'thread'},{kind:'usage',threadId:'thread'},
 {kind:'agent',threadId:'thread',agentId:'child'},{kind:'navigation'},
])('denies the fixed device action from non-main surface %j',surface=>{
 expect(githubDeviceAllowed(surface as DesktopSurface)).toBe(false);
});
