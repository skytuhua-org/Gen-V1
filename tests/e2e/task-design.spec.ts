import {test,expect} from '@playwright/test';
import {serveTaskFixture,taskFixture,type TaskSpec} from './task-interface-fixture';

const choices={criteria:[{id:'price',label:'Monthly price',unit:'credits'},{id:'capacity',label:'Project slots'}],options:[{id:'small',label:'Starter',values:{price:12,capacity:1}},{id:'large',label:'Team',values:{price:28,capacity:6}}]};
const spec:TaskSpec={root:'root',elements:{root:{type:'Stack',props:{gap:'md'},children:['choice','comparison']},choice:{type:'ChoiceList',props:{stateKey:'choice',label:'Delivery',options:[{value:'local',label:'Local export'},{value:'review',label:'Review here'}]}},comparison:{type:'Comparison',props:{dataBinding:'plans',stateKey:'plan'}}}};

for(const theme of ['light','dark'] as const)test(`${theme} selections are neutral while keyboard focus remains visible`,async({page})=>{
 const snapshot=taskFixture(spec,{plans:choices},{choice:'local'});snapshot.settings.theme=theme;
 await serveTaskFixture(page,snapshot);await page.goto('/');
 const selected=page.locator('.task-choice.is-selected');await expect(selected).toBeVisible();
 const appearance=await selected.evaluate(node=>{const rgb=(value:string)=>value.match(/[\d.]+/g)!.slice(0,3).map(Number);return {background:rgb(getComputedStyle(node).backgroundColor),border:rgb(getComputedStyle(node).borderTopColor),canvas:rgb(getComputedStyle(document.body).backgroundColor)};});
 for(const color of [appearance.background,appearance.border,appearance.canvas])expect(Math.max(...color)-Math.min(...color)).toBeLessThanOrEqual(2);
 if(theme==='dark')expect(appearance.canvas).toEqual([0,0,0]);
 const selectedColumn=page.locator('.everyday-diff .is-selected').first();const color=await selectedColumn.evaluate(node=>getComputedStyle(node).backgroundColor.match(/\d+/g)!.slice(0,3).map(Number));expect(Math.max(...color)-Math.min(...color)).toBeLessThanOrEqual(2);
 await selected.focus();const outline=await selected.evaluate(node=>({width:parseFloat(getComputedStyle(node).outlineWidth),style:getComputedStyle(node).outlineStyle}));expect(outline.width).toBeGreaterThanOrEqual(2);expect(outline.style).not.toBe('none');
});

test('unclassified chart and progress data use neutral ink rather than an action color',async({page})=>{
 const spec:TaskSpec={root:'data',elements:{data:{type:'Stack',props:{},children:['chart','progress']},chart:{type:'Chart',props:{kind:'bar',rowsBinding:'rows',xKey:'name',yKey:'value'}},progress:{type:'Progress',props:{dataBinding:'progress',max:10}}}};
 await serveTaskFixture(page,taskFixture(spec,{rows:[{name:'Before',value:3},{name:'After',value:8}],progress:6}));await page.goto('/');await expect(page.locator('.chart rect').first()).toBeVisible();
 const colors=await page.locator('.chart rect').evaluateAll(nodes=>nodes.map(node=>getComputedStyle(node).fill));
 for(const value of colors){const rgb=value.match(/[\d.]+/g)!.slice(0,3).map(Number);expect(Math.max(...rgb)-Math.min(...rgb)).toBeLessThanOrEqual(2);}
});
