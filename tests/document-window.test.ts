import {expect,it} from 'vitest';
import {validateSurface} from '../packages/ui-catalog';

const spec=(props:Record<string,unknown>)=>({root:'doc',elements:{doc:{type:'Document',props}}});
it('admits a window document with a durable draft key without changing legacy documents',()=>{
 expect(()=>validateSurface(spec({title:'Handoff',dataBinding:'handoff',presentation:'window',editableStateKey:'handoffDraft',linkLabel:'Open handoff'}))).not.toThrow();
 expect(()=>validateSurface(spec({title:'Agreement',resourceId:'agreement',download:true}))).not.toThrow();
});
it('rejects editable inline documents and malformed window state keys',()=>{
 expect(()=>validateSurface(spec({text:'Draft',editableStateKey:'draft'}))).toThrow();
 expect(()=>validateSurface(spec({text:'Draft',presentation:'window',editableStateKey:'__proto__'}))).toThrow();
 expect(()=>validateSurface(spec({text:'Draft',presentation:'window',script:'execute'}))).toThrow();
});

it('pairs a document proposal with its own embedded source and draft state',()=>{
 const handoff={root:'handoff',elements:{
  handoff:{type:'Split',props:{},children:['draft','form']},
  draft:{type:'Document',props:{presentation:'embedded',dataBinding:'source',editableStateKey:'draft'}},
  form:{type:'Form',props:{actionId:'propose',payloadFromState:{document:'draft'},documentDraft:{dataBinding:'source',payloadKey:'document'}}},
 }};
 expect(()=>validateSurface(handoff)).not.toThrow();
 const wrong=structuredClone(handoff);wrong.elements.form.props.documentDraft.dataBinding='other';
 expect(()=>validateSurface(wrong)).toThrow(/matching embedded document/i);
});
