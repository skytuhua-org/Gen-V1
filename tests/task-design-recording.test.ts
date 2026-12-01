import {spawnSync} from 'node:child_process';
import {expect,it} from 'vitest';
import {CAPABILITIES,validateSurface} from '../packages/ui-catalog';
import {taskDesignScenes,TASK_DESIGN_SELECTORS} from '../scripts/task-design-scenes';

it('keeps all 48 advertised components in 20 valid recording scenes with visible selectors',()=>{
 const scenes=taskDesignScenes();expect(scenes).toHaveLength(20);
 const recorded=new Set(scenes.flatMap(scene=>{validateSurface(scene.spec);return Object.values(scene.spec.elements).map(node=>node.type);}));
 expect([...recorded].sort()).toEqual(CAPABILITIES.map(component=>component.name).sort());expect(recorded.size).toBe(48);
 for(const component of recorded)expect(TASK_DESIGN_SELECTORS[component]).toBeTruthy();
 for(const scene of scenes)expect(scene.threadTitle).toBeTruthy();
 expect(scenes.filter(scene=>scene.threadTitle===scene.title)).toEqual([]);
});

it('records an editable prepared handoff and an explicit download proposal beside disclosed source evidence',()=>{
 const delivery=taskDesignScenes().find(scene=>scene.id==='delivery')!;
 const {elements}=delivery.spec;
 expect(elements.delivery).toMatchObject({type:'Split',children:['handoff','inspector']});
 expect(elements.inspector).toMatchObject({type:'Stack',children:['form','sources']});
 expect(elements.handoff).toMatchObject({type:'Document',props:{title:'Delivery handoff',dataBinding:'handoff',presentation:'embedded',editableStateKey:'handoffDraft',linkLabel:'Open handoff'}});
 expect(delivery.inputs.handoff).toMatch(/Agreement handoff/);
 expect(elements.form.props).toMatchObject({actionId:'proposeDelivery',submitLabel:'Prepare download',payloadFromState:{document:'handoffDraft',note:'note',format:'format',includeOriginal:'original'}});
 expect(elements.sources).toMatchObject({type:'Disclosure',props:{title:'Source files'},children:['bundle']});
 expect(elements.document).toMatchObject({type:'Document',props:{resourceId:'agreement'}});
 expect(elements.files.type).toBe('Tree');expect(elements.evidence.type).toBe('EvidenceList');
});

it('records topic continuation through the composer without an automatic question footer',()=>{
 const questions=taskDesignScenes().find(scene=>scene.id==='questions')!;
 expect(questions.spec.elements.questions).toMatchObject({children:['retry','limits'],props:{presentation:'question-navigation'}});
 expect(questions.spec.elements.ask).toBeUndefined();
 expect(questions.spec.elements.question).toBeUndefined();
 expect(questions.spec.elements.retry).toMatchObject({type:'Disclosure',props:{onOpenActionId:'answer'}});
});

it('records the supplied migration changes as full-width evidence with linked schema and disclosed SQL',()=>{
 const migration=taskDesignScenes().find(scene=>scene.id==='migration')!;
 const {root,elements}=migration.spec;
 expect(elements[root]).toMatchObject({type:'Stack',children:['outcome','tables','schema','sqlDetails','summary']});
 expect(elements.tables).toMatchObject({type:'Tabs',props:{stateKey:'table'},children:['workspaces','users','projects','messages']});
 expect(elements.schema).toMatchObject({type:'RelationshipGraph',props:{stateKey:'table',orientation:'horizontal',highlightSelection:true}});
 for(const table of ['workspaces','users','projects','messages']){
  expect(elements[table]).toMatchObject({type:'Table',props:{rowsBinding:table,changesBinding:table+'Changes',rowKey:'id'}});
 }
 expect(elements.sqlDetails).toMatchObject({type:'Disclosure',props:{title:'Inspect SQL',stateKey:'migrationSqlOpen'},children:['sql']});
 expect(elements.sql).toMatchObject({type:'Code',props:{dataBinding:'migrationSql',language:'sql'}});
 expect(Object.values(elements).filter(node=>node.type==='Split'||node.props.actionId)).toEqual([]);
});

it('reports the pinned production target and matched capture policy without opening the app',()=>{
 const revision='2d14ddbb3cebbb170268997a9a7d932bfd38ea88';
 const result=spawnSync(process.execPath,['--import','tsx','scripts/record-task-design.ts','--list',
  '--app-url','http://127.0.0.1:5481','--revision',revision,'--viewport','1440x1000','--motion','reduced'],{encoding:'utf8'});
 expect(result.status,result.stderr).toBe(0);
 expect(JSON.parse(result.stdout)).toMatchObject({capture:{
  appUrl:'http://127.0.0.1:5481/',revision,viewport:{width:1440,height:1000},motion:'reduced',
 }});
});
