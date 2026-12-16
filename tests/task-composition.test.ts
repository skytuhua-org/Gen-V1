import {expect,it} from 'vitest';
import {COMPOSITION_EXAMPLES} from '../packages/ui-catalog/composition-examples';
import {CAPABILITIES,validateSurface} from '../packages/ui-catalog';
import {discoverCapabilities} from '../packages/core/discovery';
import {PRESENTATION_POLICY} from '../packages/runtime-pi/presentation-policy';

it('offers different task structures rather than relabeled versions of one workflow screen',()=>{
 expect(COMPOSITION_EXAMPLES.length).toBeGreaterThanOrEqual(6);
 const mechanics=new Set(CAPABILITIES.map(item=>item.name));
 for(const example of COMPOSITION_EXAMPLES){validateSurface(example.spec);for(const component of example.components)expect(mechanics.has(component)).toBe(true);}
 for(const family of ['time','review','investigation']){
  const examples=COMPOSITION_EXAMPLES.filter(example=>example.id.startsWith(family+'-'));expect(examples).toHaveLength(2);
  const structure=(spec:typeof examples[number]['spec'])=>Object.values(spec.elements).map(node=>[node.type,node.children?.length??0]);
  expect(structure(examples[0].spec)).not.toEqual(structure(examples[1].spec));
 }
});
it('keeps composition examples out of the cheap index and returns at most two relevant examples with schema discovery',async()=>{
 expect(await discoverCapabilities({})).not.toHaveProperty('compositionExamples');
 const detail=await discoverCapabilities({query:'SchedulePicker',details:true});expect(detail).toHaveProperty('compositionExamples');
 const examples=(detail as unknown as {compositionExamples:typeof COMPOSITION_EXAMPLES}).compositionExamples;
 expect(examples).toHaveLength(2);expect(examples.every(example=>example.components.includes('SchedulePicker'))).toBe(true);
 expect(await discoverCapabilities({query:'SchedulePicker',details:true,offset:1})).not.toHaveProperty('compositionExamples');
});
it('guides object-specific composition within the current inline constraints without growing the prompt',()=>{
 expect(PRESENTATION_POLICY).toContain('working object');expect(PRESENTATION_POLICY).toContain('composer width');expect(PRESENTATION_POLICY).toContain('chat owns scrolling');
 expect(PRESENTATION_POLICY).not.toContain('1040px');expect(PRESENTATION_POLICY).not.toContain('blue-filled');
 expect(Buffer.byteLength(PRESENTATION_POLICY)).toBeLessThan(10000);
});

it('keeps task-specific mechanics discoverable without repeating them in every legacy prompt',async()=>{
 for(const phrase of ['member hours','site visit may combine','Review draft • Notices','PR creation, merge conflicts','Document presentation'])expect(PRESENTATION_POLICY).not.toContain(phrase);
 const examples=Object.fromEntries(COMPOSITION_EXAMPLES.map(example=>[example.id,example]));
 expect(examples['visit-facts'].purpose).toMatch(/member hours.*visitor windows.*reservation limits.*deadlines.*guest\/safety.*booking/);
 expect(examples['kit-comparison'].purpose).toMatch(/concrete totals.*one chooser/);
 expect(examples['time-visits'].components).toEqual(expect.arrayContaining(['MapView','SchedulePicker']));
 expect(examples['review-copy'].components).toContain('ReviewQueue');
 expect(examples['review-patch'].components).toEqual(expect.arrayContaining(['Diff','ReviewQueue']));
 expect(examples['document-signing'].purpose).toMatch(/Omit routine banners.*source\/signature explanation/);
 const descriptions=Object.fromEntries(CAPABILITIES.map(item=>[item.name,item.description]));
 expect(descriptions.RelationshipGraph).toContain('vertical commit rows');
 expect(descriptions.DocumentPreview).toContain('Source and signature details');
 expect(descriptions.SignaturePad).toContain('Multi-stroke marks');
 const detail=await discoverCapabilities({query:'DocumentPreview',details:true});
 expect(JSON.stringify(detail)).toContain('Source and signature details');
});
it('lets ordinary topics continue in the main conversation composer instead of an automatic question form',()=>{
 expect(PRESENTATION_POLICY).not.toContain('A question Form clears');
 expect(PRESENTATION_POLICY).toContain('main conversation composer');
 const guidance=JSON.stringify(CAPABILITIES.map(item=>item.description));
 expect(guidance).not.toContain('sibling');
 expect(guidance).not.toContain('durable new root question');
 expect(guidance).toContain('main conversation composer');
});
it('pairs document editing with the signing composition as distinct arrangements',()=>{
 const examples=Object.fromEntries(COMPOSITION_EXAMPLES.map(example=>[example.id,example]));
 const edit=examples['document-edit'],signing=examples['document-signing'];
 expect(edit).toBeDefined();expect(signing).toBeDefined();
 validateSurface(edit.spec);validateSurface(signing.spec);
 expect(edit.spec.root).toBe('handoff');expect(signing.spec.root).toBe('signing');
 const types=(spec:typeof edit.spec)=>Object.values(spec.elements).map(node=>node.type);
 expect(types(edit.spec)).toEqual(['Document']);
 expect(edit.spec.elements.handoff.props.editableStateKey).toBe('handoffDraft');
 expect(types(signing.spec)).toContain('DocumentPreview');expect(types(signing.spec)).toContain('SignaturePad');
});
it('keeps a single preference form distinct from kit comparison',()=>{
 const examples=Object.fromEntries(COMPOSITION_EXAMPLES.map(example=>[example.id,example]));
 const prefs=examples['preferences-single'],kits=examples['kit-comparison'];
 expect(prefs).toBeDefined();expect(kits).toBeDefined();
 validateSurface(prefs.spec);validateSurface(kits.spec);
 expect(prefs.spec.root).toBe('prefs');
 const types=(spec:typeof prefs.spec)=>Object.values(spec.elements).map(node=>node.type);
 expect(types(prefs.spec)).toEqual(['Form','Select','Input']);
 expect(types(prefs.spec)).not.toContain('Grid');
 expect(prefs.spec.elements.prefs.type).toBe('Form');expect(prefs.spec.elements.prefs.props.actionId).toBe('submitPreference');
 expect(types(kits.spec)).toContain('Comparison');
});
it('pairs image annotation with the export composition as distinct arrangements',()=>{
 const examples=Object.fromEntries(COMPOSITION_EXAMPLES.map(example=>[example.id,example]));
 const feedback=examples['image-feedback'],exp=examples['image-export'];
 expect(feedback).toBeDefined();expect(exp).toBeDefined();
 validateSurface(feedback.spec);validateSurface(exp.spec);
 expect(feedback.spec.root).toBe('pins');
 const types=(spec:typeof feedback.spec)=>Object.values(spec.elements).map(node=>node.type);
 expect(types(feedback.spec)).toEqual(['ImageAnnotator']);
 expect(exp.spec.elements.image).toMatchObject({type:'ImageCompare',props:{presentation:'export-workbench'}});expect(types(exp.spec)).toContain('ImageAnnotator');expect(types(exp.spec)).toContain('ParameterControls');
 const mechanics=new Set(CAPABILITIES.map(item=>item.name));
 for(const id of ['document-edit','preferences-single','image-feedback'])for(const component of examples[id].components)expect(mechanics.has(component)).toBe(true);
});
it('returns the new examples within the two-entry discovery bound',async()=>{
 for(const [query,id] of [['Document','document-edit'],['Select','preferences-single'],['ImageAnnotator','image-feedback']] as const){
  const detail=await discoverCapabilities({query,details:true}) as unknown as {compositionExamples:typeof COMPOSITION_EXAMPLES};
  expect(detail.compositionExamples.length).toBeLessThanOrEqual(2);
  expect(detail.compositionExamples.some(example=>example.id===id)).toBe(true);
 }
 expect(await discoverCapabilities({query:'Document'})).not.toHaveProperty('compositionExamples');

});
it('offers each approved task composition to capability discovery',async()=>{
 const approved=[
  ['time-offered','SchedulePicker'],['time-visits','SchedulePicker'],['review-copy','ReviewQueue'],['review-patch','ReviewQueue'],
  ['investigation-failure','Diagnostics'],['investigation-latency','TraceWaterfall'],['software-release','Pipeline'],['image-export','ImageCompare'],
  ['measurements','Comparison'],['private-entry','CredentialEntry'],['document-signing','DocumentPreview'],['questions','Disclosure'],
  ['migration','RelationshipGraph'],['work-objects','WorkflowBoard'],['delivery','Document'],['records','EditableTable'],
  ['place-comparison','MapView'],['log-incident','LogExplorer'],
 ];
 for(const [id,capability] of approved){
  const detail=await discoverCapabilities({query:capability,details:true});
  const examples=(detail as typeof detail & {compositionExamples?:typeof COMPOSITION_EXAMPLES}).compositionExamples;
  expect((examples??[]).map(example=>example.id),capability).toContain(id);
 }
});

it('keeps the working object outside the inspector tabs for release and workflow reviews',()=>{
 for(const [id,anchor] of [['software-release','Pipeline'],['work-objects','WorkflowBoard']]){
  const spec=COMPOSITION_EXAMPLES.find(example=>example.id===id)?.spec;
  expect(spec,id).toBeDefined();
  const root=spec!.elements[spec!.root];
  expect(root.type).toBe('Stack');
  expect(root.children?.map(child=>spec!.elements[child].type)).toContain(anchor);
  expect(root.children?.map(child=>spec!.elements[child].type)).toContain('Tabs');
 }
});

it('discovers a migration review with full-width records before its compact schema and supplied SQL',async()=>{
 const result=await discoverCapabilities({query:'RelationshipGraph',details:true});
 const migration=result.compositionExamples?.find(example=>example.id==='migration');
 expect(migration).toBeDefined();
 const {elements,root}=migration!.spec;
 expect(elements[root]).toMatchObject({type:'Stack',children:['tables','schema','sqlDetails']});
 expect(elements.tables).toMatchObject({type:'Tabs',props:{stateKey:'table'},children:['workspaces','users']});
 expect(elements.schema).toMatchObject({type:'RelationshipGraph',props:{stateKey:'table',orientation:'horizontal',highlightSelection:true}});
 expect(elements.sqlDetails).toMatchObject({type:'Disclosure',props:{title:'Inspect SQL'},children:['sql']});
 expect(elements.sql).toMatchObject({type:'Code',props:{dataBinding:'migrationSql',language:'sql'}});
 expect(migration!.components).not.toContain('Split');
});

it('prefers a composition covering the requested tools and offers a distinct alternative',async()=>{
 const ids=async(query:string)=>{
  const detail=await discoverCapabilities({query,details:true});
  return (detail.compositionExamples??[]).map(example=>example.id);
 };
 expect((await ids('MapView Comparison'))[0]).toBe('place-comparison');
 expect(await ids('LogExplorer TraceWaterfall')).toEqual(['investigation-latency','log-incident']);
});
