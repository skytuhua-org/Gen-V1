import {expect,it} from 'vitest';
import {parseAgentCursorPayload} from '../packages/agent-projection/index.ts';
import {parseResearchCursorPayload} from '../packages/research/repository.ts';

const hash=(letter:string)=>letter.repeat(64);

it('accepts canonical agent cursor payloads and rejects malformed or foreign evidence',()=>{
 const scope=hash('a'),version=hash('b');
 expect(parseAgentCursorPayload({kind:'inventory',scope,position:'order-key',version})).toMatchObject({kind:'inventory'});
 expect(parseAgentCursorPayload({kind:'history',scope,position:2,version:1})).toMatchObject({kind:'history'});
 expect(parseAgentCursorPayload({kind:'content',scope,position:10,version:'3:'+hash('c'),messageId:'message-1'})).toMatchObject({kind:'content'});
 for(const value of [
  {kind:'inventory',scope,position:'order-key',version,foreign:true},
  {kind:'inventory',scope:'bad',position:'order-key',version},
  {kind:'inventory',scope,position:2,version},
  {kind:'history',scope,position:'2',version:1},
  {kind:'history',scope,position:2,version:1,messageId:'foreign'},
  {kind:'content',scope,position:10,version:'3:'+hash('c')},
  {kind:'content',scope,position:'10',version:'3:'+hash('c'),messageId:'message-1'},
  {kind:'content',scope,position:10,version:'wrong',messageId:'message-1'},
 ])expect(parseAgentCursorPayload(value)).toBeNull();
});

it('accepts canonical research cursor payloads and rejects malformed or foreign evidence',()=>{
 const binding=hash('d'),after=hash('e')+':source-1';
 expect(parseResearchCursorPayload({binding,after})).toEqual({binding,after});
 for(const value of [{binding,after,foreign:true},{binding:'bad',after},{binding,after:'bad'},{binding,after:2},null])
  expect(parseResearchCursorPayload(value)).toBeNull();
});
