import {expect,it} from 'vitest';
import {COMPOSITION_EXAMPLES} from '../packages/ui-catalog/composition-examples';
import {CAPABILITIES,validateSurface} from '../packages/ui-catalog';
import {discoverCapabilities} from '../packages/core/discovery';
import {PRESENTATION_POLICY} from '../packages/runtime-pi/presentation-policy';

it('offers different task structures rather than relabeled versions of one workflow screen',()=>{
 expect(COMPOSITION_EXAMPLES.length).toBeGreaterThanOrEqual(6);
 const mechanics=new Set(CAPABILITIES.map(item=>item.name));
 for(const example of COMPOSITION_EXAMPLES){validateSurface(example.spec);for(const component of example.components)expect(mechanics.has(component)).toBe(true);}
 const investigation=COMPOSITION_EXAMPLES.filter(example=>example.id.startsWith('investigation-'));
 expect(investigation).toHaveLength(2);
 const structure=(spec:typeof investigation[number]['spec'])=>Object.values(spec.elements).map(node=>[node.type,node.children?.length??0]);
 expect(structure(investigation[0].spec)).not.toEqual(structure(investigation[1].spec));
});
it('keeps composition examples out of the cheap index and returns at most two relevant examples with schema discovery',async()=>{
 expect(await discoverCapabilities({})).not.toHaveProperty('compositionExamples');
 const detail=await discoverCapabilities({query:'Diagnostics',details:true});expect(detail).toHaveProperty('compositionExamples');
 const examples=(detail as unknown as {compositionExamples:typeof COMPOSITION_EXAMPLES}).compositionExamples;
 expect(examples.length).toBeGreaterThanOrEqual(1);expect(examples.length).toBeLessThanOrEqual(2);
 expect(examples.every(example=>example.components.includes('Diagnostics'))).toBe(true);
 expect(await discoverCapabilities({query:'Diagnostics',details:true,offset:1})).not.toHaveProperty('compositionExamples');
});
it('guides object-specific composition within the current inline constraints without growing the prompt',()=>{
 expect(PRESENTATION_POLICY).toContain('working object');expect(PRESENTATION_POLICY).toContain('composer width');expect(PRESENTATION_POLICY).toContain('chat owns scrolling');
 expect(PRESENTATION_POLICY).not.toContain('1040px');expect(PRESENTATION_POLICY).not.toContain('blue-filled');
 expect(PRESENTATION_POLICY).toContain('Never ask for a secret in chat or in a form; tell the user to add it in Settings, Agent, Environment variables.');
 expect(Buffer.byteLength(PRESENTATION_POLICY)).toBeLessThan(10000);
});

it('keeps task-specific mechanics discoverable without repeating them in every legacy prompt',async()=>{
 for(const phrase of ['member hours','site visit may combine','Review draft • Notices','PR creation, merge conflicts','Document presentation'])expect(PRESENTATION_POLICY).not.toContain(phrase);
 const examples=Object.fromEntries(COMPOSITION_EXAMPLES.map(example=>[example.id,example]));
 expect(examples['visit-facts'].purpose).toMatch(/member hours.*visitor windows.*reservation limits.*deadlines.*guest\/safety.*booking/);
 expect(examples['kit-comparison'].purpose).toMatch(/concrete totals.*one chooser/);
 const detail=await discoverCapabilities({query:'TraceWaterfall',details:true});
 expect(JSON.stringify(detail)).toContain('timing waterfall');
});
it('lets ordinary topics continue in the main conversation composer instead of an automatic question form',()=>{
 expect(PRESENTATION_POLICY).not.toContain('A question Form clears');
 expect(PRESENTATION_POLICY).toContain('main conversation composer');
 const guidance=JSON.stringify(CAPABILITIES.map(item=>item.description));
 expect(guidance).not.toContain('sibling');
 expect(guidance).not.toContain('durable new root question');
 expect(guidance).toContain('main conversation composer');
});
it('keeps the inline document example valid without editable window props',()=>{
 const examples=Object.fromEntries(COMPOSITION_EXAMPLES.map(example=>[example.id,example]));
 const edit=examples['document-edit'];
 expect(edit).toBeDefined();
 validateSurface(edit.spec);
 expect(edit.spec.root).toBe('handoff');
 expect(Object.values(edit.spec.elements).map(node=>node.type)).toEqual(['Document']);
 expect(edit.spec.elements.handoff.props).not.toHaveProperty('editableStateKey');
 expect(edit.spec.elements.handoff.props).not.toHaveProperty('presentation');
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
it('returns kept examples within the two-entry discovery bound',async()=>{
 for(const [query,id] of [['Document','document-edit'],['Select','preferences-single'],['TraceWaterfall','investigation-trace']] as const){
  const detail=await discoverCapabilities({query,details:true}) as unknown as {compositionExamples:typeof COMPOSITION_EXAMPLES};
  expect(detail.compositionExamples.length).toBeLessThanOrEqual(2);
  expect(detail.compositionExamples.some(example=>example.id===id)).toBe(true);
 }
 expect(await discoverCapabilities({query:'Document'})).not.toHaveProperty('compositionExamples');
});
