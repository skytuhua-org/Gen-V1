import {expect,it} from 'vitest';
import {activityOutputRows} from '../apps/web/src/activity-output';
it.each([['first\nsecond'],['first\nsecond\n'],['first\n','next\n'],['first','']])('retains presentation row identities and newlines for %j',(...contents:string[])=>{
 const messages=contents.map((content,index)=>({id:`message-${index}`,content}));
 const rows=activityOutputRows(messages),text=contents.join('\n');
 expect(rows.map(row=>row.id)).toEqual(contents.length===1?['message-0:0','message-0:1']:contents[1]?['message-0:0','message-0:1','message-1:0']:['message-0:0']);
 expect(rows.map(row=>row.text).join('\n')+(text.endsWith('\n')?'\n':'')).toBe(text);
});
