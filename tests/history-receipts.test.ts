import {expect,it} from 'vitest';
import {historyReceiptsForThread} from '../packages/runtime-official/history-receipts.ts';

const marker=(threadId:string,inputId='input-1',inputIds=[inputId])=>'[harness-input:v1] '+JSON.stringify({inputId,inputIds,threadId,runId:'run-1',epoch:0})+'\n{"prompt":"fixture"}';
const userMessage=(text:string,uuid='message-1')=>({type:'user',uuid,message:{role:'user',content:[{type:'text',text}]}});

it('projects a valid marked user transcript message into its receipt',()=>{
 expect(historyReceiptsForThread([userMessage(marker('thread-1'))],'thread-1')).toEqual([{uuid:'message-1',inputIds:['input-1']}]);
});

it('keeps every input id from a valid batched marker',()=>{
 expect(historyReceiptsForThread([userMessage(marker('thread-1','input-1',['input-1','input-2']))],'thread-1')).toEqual([{uuid:'message-1',inputIds:['input-1','input-2']}]);
});

it.each([
 ['wrong thread',userMessage(marker('thread-2'))],
 ['malformed marker json',userMessage('[harness-input:v1] {bad\n{}')],
 ['missing input ids',userMessage('[harness-input:v1] '+JSON.stringify({threadId:'thread-1',runId:'run-1',epoch:0})+'\n{}')],
 ['non-user transcript row',{...userMessage(marker('thread-1')),type:'assistant'}],
 ['non-user inner message',{type:'user',uuid:'message-1',message:{role:'assistant',content:[{type:'text',text:marker('thread-1')}]}},],
])('returns no receipt for %s',(_name,message)=>{
 expect(historyReceiptsForThread([message],'thread-1')).toEqual([]);
});
