import {describe,it,expect,vi} from 'vitest';
import {createShellLayoutWriter} from '../apps/web/src/shell-layout';

describe('shell layout persistence',()=>{
 it('coalesces resize bursts and flushes the latest final layout',()=>{
  vi.useFakeTimers();try{
   const writes:unknown[]=[];
   const writer=createShellLayoutWriter(value=>writes.push(value));
   const layout={sidebarCollapsed:false,sidebarWidth:218,rightPanelOpen:true,rightPanelWidth:500,rightPanelMaximized:false,activeTab:'artifact' as const,openTabs:['artifact' as const],pinnedTabs:['artifact' as const],activeArtifactId:null,folded:{}};
   writer.queue(layout);expect(writes).toHaveLength(1);
   for(const width of [501,502,503])writer.queue({...layout,rightPanelWidth:width});
   expect(writes).toHaveLength(1);
   vi.advanceTimersByTime(150);
   expect(writes).toHaveLength(2);expect((writes[1] as typeof layout).rightPanelWidth).toBe(503);
   writer.queue({...layout,rightPanelWidth:504});writer.flush();
   expect((writes.at(-1) as typeof layout).rightPanelWidth).toBe(504);
  }finally{vi.useRealTimers();}
 });
});
