import {expect,it} from 'vitest';
import {windowsAppContainerLauncherStatusSchema} from '../packages/core/windows-appcontainer-backend.ts';
const sid='S-1-15-2-1-2-3-4-5-6-7';

it('accepts canonical AppContainer status evidence',()=>{
  expect(windowsAppContainerLauncherStatusSchema.safeParse({state:'RUNNING',pid:1234,launcherPid:4321,appContainerSid:sid,lpac:true}).success).toBe(true);
  expect(windowsAppContainerLauncherStatusSchema.safeParse({state:'EXITED',pid:1234,exitCode:0,timedOut:false,jobProcessesTotal:1,jobProcessesActive:0,appContainerSid:sid,stopRequested:false}).success).toBe(true);
});

it('rejects foreign or malformed AppContainer launcher status evidence',()=>{
  const running={state:'RUNNING',pid:1234,launcherPid:4321,appContainerSid:sid,lpac:true};
  expect(windowsAppContainerLauncherStatusSchema.safeParse({...running,foreign:true}).success).toBe(false);
  expect(windowsAppContainerLauncherStatusSchema.safeParse({...running,lpac:undefined}).success).toBe(false);
  expect(windowsAppContainerLauncherStatusSchema.safeParse({state:'EXITED',pid:1234,exitCode:0,timedOut:false,jobProcessesTotal:1,jobProcessesActive:-1,appContainerSid:sid,stopRequested:false}).success).toBe(false);
  expect(windowsAppContainerLauncherStatusSchema.safeParse({state:'EXITED',pid:1234,exitCode:0,timedOut:false,jobProcessesTotal:1,jobProcessesActive:0,appContainerSid:'S-1-5-32-544',stopRequested:false}).success).toBe(false);
});
