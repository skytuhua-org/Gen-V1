import io
path = 'apps/desktop/main.ts'
s = io.open(path, encoding='utf-8', newline='').read()

old = "import type {ConnectionProviderId} from '../../packages/contracts/connections.ts';"
new = "import {isConnectionProviderId,type ConnectionProviderId} from '../../packages/contracts/connections.ts';"
assert old in s; s = s.replace(old, new, 1)

old = " if(!hold||hold.version!==1||!desktopId(hold.flowId)||typeof hold.providerId!=='string'||hold.state!=='blocked')return;"
new = " if(!hold||hold.version!==1||!desktopId(hold.flowId)||!isConnectionProviderId(hold.providerId)||hold.state!=='blocked')return;"
assert old in s; s = s.replace(old, new, 1)

old = "  signInFlows.adoptHeld({id:hold.flowId,providerId:hold.providerId as never,accountId:null,state:'blocked',startedAt:new Date().toISOString(),updatedAt:new Date().toISOString(),message:'Native shutdown was not confirmed before the last shutdown.'});"
new = "  signInFlows.adoptHeld({id:hold.flowId,providerId:hold.providerId,accountId:null,state:'blocked',startedAt:new Date().toISOString(),updatedAt:new Date().toISOString(),message:'Native shutdown was not confirmed before the last shutdown.'});"
assert old in s; s = s.replace(old, new, 1)

io.open(path, 'w', encoding='utf-8', newline='').write(s)
print('refined')
