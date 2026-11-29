import {describe,expect,it} from 'vitest';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {ModelPicker} from '../apps/web/src/ModelPicker.tsx';
import {ComposerTaskActions} from '../apps/web/src/ComposerToolbar.tsx';
import type {ModelInfo} from '../packages/contracts';

const model:ModelInfo={id:'review/local-fixture',name:'Fixture',provider:'review'};

describe('ModelPicker disabled states',()=>{
 it('keeps the model name and explains the lock with each held reason',()=>{
  for(const reason of ['read-only','archived','waiting for a pending action','detached','closing'] as const){
   const html=renderToStaticMarkup(createElement(ModelPicker,{models:[model],modelId:model.id,onChange:()=>{},disabled:true,heldReason:reason}));
   expect(html).toContain('>Fixture<');
   expect(html).toContain(`title="Model selection is locked — thread is ${reason}"`);
   expect(html).toContain(`aria-label="Model selection is locked — thread is ${reason}"`);
  }
 });
 it('keeps the busy title when disabled without a held reason',()=>{
  const html=renderToStaticMarkup(createElement(ModelPicker,{models:[model],modelId:model.id,onChange:()=>{},disabled:true}));
  expect(html).toContain('title="Wait for the active run to finish to change models"');
  expect(html).toContain('aria-label="Model"');
 });
 it('explains an empty catalog when nothing is connected',()=>{
  const html=renderToStaticMarkup(createElement(ModelPicker,{models:[],modelId:'',onChange:()=>{}}));
  expect(html).toContain('title="No models available — check the provider connection"');
 });
 it('leaves the enabled trigger unchanged',()=>{
  const html=renderToStaticMarkup(createElement(ModelPicker,{models:[model],modelId:model.id,onChange:()=>{}}));
  expect(html).toContain('title="Fixture"');
  expect(html).toContain('aria-label="Model"');
 });
});

describe('ComposerTaskActions change counts',()=>{
 const props={onChanges:()=>{},onCreatePR:()=>{}};
 it('renders only the Changes label for a zero summary',()=>{
  const html=renderToStaticMarkup(createElement(ComposerTaskActions,{...props,changeSummary:{added:0,removed:0}}));
  expect(html).not.toContain('composer-change-counts');
  expect(html).toContain('>Changes<');
 });
 it('renders counts when any line changed',()=>{
  const html=renderToStaticMarkup(createElement(ComposerTaskActions,{...props,changeSummary:{added:2,removed:0}}));
  expect(html).toContain('>+2<');
  expect(html).toContain('>−0<');
 });
 it('renders the plain label when the summary is absent',()=>{
  const html=renderToStaticMarkup(createElement(ComposerTaskActions,{...props}));
  expect(html).not.toContain('composer-change-counts');
 });
});
