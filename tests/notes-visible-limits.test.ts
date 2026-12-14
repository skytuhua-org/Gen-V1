import {describe,expect,it} from 'vitest';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {MemoryNote,TaskMemory} from '../apps/web/src/TaskMemory.tsx';
import type {TaskMemory as Note,Snapshot} from '../packages/contracts';

const note:Note={id:'n1',threadId:'t1',key:'date-format',content:'Use ISO dates.',revision:3,author:'user',updatedAt:''};
const blank:Note={id:'',threadId:'t1',key:'',content:'',revision:0,author:'user',updatedAt:''};
const panel=(memory:Note[],threadId='t1')=>renderToStaticMarkup(createElement(TaskMemory,{snapshot:{memory} as Snapshot,threadId}));

describe('Notes field counters',()=>{
 it('shows a live 0/64 counter and hidden maximum hint on the create key field',()=>{
  const html=renderToStaticMarkup(createElement(MemoryNote,{note:blank,threadId:'t1',fresh:true}));
  expect(html).toContain('0/64');
  expect(html).toContain('Maximum 64 characters');
  const keyField=html.match(/<input[^>]*aria-describedby="([^"]+)"[^>]*>/)!;
  expect(html).toContain(`id="${keyField[1]}"`);
 });
 it('shows a UTF-8 byte content counter and hidden maximum hint in the saved-note form',()=>{
  const html=renderToStaticMarkup(createElement(MemoryNote,{note,threadId:'t1'}));
  expect(html).toContain(`${note.content.length}/768 bytes`);
  expect(html).toContain('Maximum 768 UTF-8 bytes');
  const field=html.match(/<textarea[^>]*aria-describedby="([^"]+)"[^>]*>/)!;
  expect(html).toContain(`id="${field[1]}"`);
 });
 it('counts multilingual text as bytes so the counter cannot overstate remaining space',()=>{
  const html=renderToStaticMarkup(createElement(MemoryNote,{note:{...note,content:'é'.repeat(257)},threadId:'t1'}));
  expect(html).toContain('514/768 bytes');
  expect(html).not.toContain('257/768');
 });
 it('keeps the counter aria-hidden and neutral exactly at the cap',()=>{
  const html=renderToStaticMarkup(createElement(MemoryNote,{note:{...note,content:'x'.repeat(768)},threadId:'t1'}));
  expect(html).not.toContain('memory-count is-over');
  expect(html).toContain('aria-hidden="true">768/768 bytes');
 });
 it('blocks submit and exposes the byte overage when multibyte content exceeds the cap',()=>{
  const html=renderToStaticMarkup(createElement(MemoryNote,{note:{...blank,key:'unicode',content:'🙂'.repeat(400)},threadId:'t1',fresh:true}));
  const field=html.match(/<textarea[^>]*>/)![0];
  expect(field).toContain('aria-invalid="true"');
  expect(html).toContain('1600/768 bytes');
  expect(html).toContain('Shorten this note by 832 UTF-8 bytes.');
  expect(html).toContain('role="alert"');
  const save=html.match(/<button[^>]*>Add note<\/button>/)![0];
  expect(save).toContain('disabled');
 });

 it('does not truncate input with maxLength and exposes visible key validation copy',()=>{
  const html=renderToStaticMarkup(createElement(MemoryNote,{note:{...blank,key:'bad key',content:'valid'},threadId:'t1',fresh:true}));
  const field=html.match(/<input[^>]*>/)![0];
  expect(field).not.toContain('maxLength');
  expect(field).toContain('pattern="[a-zA-Z0-9][a-zA-Z0-9_.\\-]{0,63}"');
  expect(field).toContain('aria-invalid="true"');
  expect(html).toContain('Use letters, digits, periods, underscores, and dashes; start with a letter or digit.');
  expect(html).toContain('role="alert"');
 });
 it('keeps exact key and byte caps neutral and shows danger only over the limits',()=>{
  const exact=renderToStaticMarkup(createElement(MemoryNote,{note:{...blank,key:'a'.repeat(64),content:'x'.repeat(768)},threadId:'t1',fresh:true}));
  expect(exact).not.toContain('memory-count is-over');
  expect(exact).not.toContain('aria-invalid="true"');
  const over=renderToStaticMarkup(createElement(MemoryNote,{note:{...blank,key:'a'.repeat(65),content:'x'.repeat(769)},threadId:'t1',fresh:true}));
  expect(over).toContain('Use 64 characters or fewer.');
  expect(over).toContain('Shorten this note by 1 UTF-8 bytes.');
  expect(over.match(/memory-count is-over/g)?.length).toBe(2);
 });
 it('renders a persistent visible textarea label and an h2 surface heading',()=>{
  const html=renderToStaticMarkup(createElement(TaskMemory,{snapshot:{memory:[note]} as Snapshot,threadId:'t1'}));
  expect(html).toContain('Note content');
  expect(html).toContain('<h2>Thread memory</h2>');
  expect(html).not.toContain('<h3>Thread memory</h3>');
 });
});

describe('Notes header counter and cap',()=>{
 it('always renders the n/12 counter once a conversation exists',()=>{
  expect(panel([])).toContain('0/12');
  expect(panel([note])).toContain('1/12');
 });
 it('shows the total byte budget in the header with its explanation title',()=>{
  const html=panel([note]);
  expect(html).toContain('/4096 bytes');
  expect(html).toContain('title="Total storage used across this thread&#x27;s notes (4096 bytes max)"');
 });
 it('explains the byte-full state below the 12-note cap and keeps count-full copy otherwise',()=>{
  const big=Array.from({length:6},(_,i)=>({...note,id:`n${i}`,key:`k-${i}`,content:'x'.repeat(768)}));
  const html=panel(big);
  expect(html).toContain('6/12 ·');
  expect(html).toContain('Thread notes are full. Remove or shorten a note to add another.');
  expect(html).not.toContain('12 notes saved');
  const counts=panel(Array.from({length:12},(_,i)=>({...note,id:`n${i}`,key:`k-${i}`})));
  expect(counts).toContain('12 notes saved. Remove a note to add another.');
 });
 it('explains the cap only at 12 notes',()=>{
  const notes=Array.from({length:12},(_,i)=>({...note,id:`n${i}`,key:`k-${i}`}));
  expect(panel(notes)).toContain('12 notes saved. Remove a note to add another.');
  expect(panel([note])).not.toContain('remove a note to add another');
 });
 it('explains the disabled + button when no conversation is chosen',()=>{
  const html=renderToStaticMarkup(createElement(TaskMemory,{snapshot:{memory:[note]} as Snapshot,threadId:undefined}));
  expect(html).toContain('title="Choose a conversation first"');
  expect(html).toContain('aria-describedby="memory-add-disabled-hint"');
  expect(html).toContain('id="memory-add-disabled-hint"');
 });
});

describe('thread memory empty state (issue #3874)',()=>{
 it('renders the exact explanatory empty state with a labelled Add note control',()=>{
  const html=panel([], 't1');
  expect(html).toContain('class="memory-empty"');
  expect(html).toContain('Nothing remembered yet.');
  expect(html).toContain('Save one durable decision for this thread. The agent sees saved notes in future requests.');
  expect(html).not.toContain('No saved notes.');
  const button=html.match(/<button[^>]*>Add note<\/button>/)![0];
  expect(button).toContain('aria-describedby="memory-empty-explainer"');
  expect(html).toContain('id="memory-empty-explainer"');
  const svgBlock=html.match(/<svg[^>]*>/)![0];
  expect(svgBlock).toContain('aria-hidden="true"');
 });
 it('hides the empty state when notes exist',()=>{
  const html=panel([{...note}], 't1');
  expect(html).not.toContain('memory-empty');
 });
 it('hides the empty state entirely when no thread is selected',()=>{
  const html=panel([],null as unknown as string);
  expect(html).not.toContain('memory-empty');
  expect(html).toContain('memory-add-disabled-hint');
 });
});

describe('thread memory byte-cap add control (issue #4095)',()=>{
 it('disables Add memory note at exactly 4096 bytes with the byte-cap copy wired in',()=>{
  const unit=Buffer.byteLength(JSON.stringify([{key:'a',content:''}]))-2; // per-note overhead excluding content
  const content=4096-unit-2; // array brackets
  const notes:Note[]=[{id:'n1',threadId:'t1',key:'a',content:'x'.repeat(content),revision:1,author:'user',updatedAt:''}];
  const html=panel(notes,'t1');
  expect(Buffer.byteLength(JSON.stringify(notes.map(({key,content})=>({key,content}))))).toBe(4096);
  expect(html).toContain('id="memory-byte-limit-note"');
  expect(html).toContain('Thread notes are full. Remove or shorten a note to add another.');
  const add=html.match(/<button[^>]*aria-label="Add memory note"[^>]*>/)![0];
  expect(add).toContain('disabled');
  expect(add).toContain('aria-describedby="memory-byte-limit-note"');
 });
 it('keeps Add memory note enabled at 4095 bytes and shows count-cap copy alone at twelve notes',()=>{
  const unit=Buffer.byteLength(JSON.stringify([{key:'a',content:''}]))-2;
  const content=4095-unit-2;
  const under:Note[]=[{id:'n1',threadId:'t1',key:'a',content:'x'.repeat(content),revision:1,author:'user',updatedAt:''}];
  const htmlUnder=panel(under,'t1');
  expect(Buffer.byteLength(JSON.stringify(under.map(({key,content})=>({key,content}))))).toBe(4095);
  const addUnder=htmlUnder.match(/<button[^>]*aria-label="Add memory note"[^>]*>/)![0];
  expect(addUnder).not.toContain('disabled');
  expect(htmlUnder).not.toContain('memory-byte-limit-note');
  const twelve:Note[]=Array.from({length:12},(_,i)=>({id:'n'+i,threadId:'t1',key:'k'+i,content:'x',revision:1,author:'user' as const,updatedAt:''}));
  const htmlTwelve=panel(twelve,'t1');
  expect(htmlTwelve).toContain('id="memory-count-limit-note"');
  expect(htmlTwelve).toContain('12 notes saved. Remove a note to add another.');
  expect(htmlTwelve).not.toContain('memory-byte-limit-note');
  const addTwelve=htmlTwelve.match(/<button[^>]*aria-label="Add memory note"[^>]*>/)![0];
  expect(addTwelve).toContain('aria-describedby="memory-count-limit-note"');
 });
 it('shows no cap copy when no thread is selected',()=>{
  const html=panel([],undefined as unknown as string);
  expect(html).not.toContain('memory-limit-note');
 });
});
