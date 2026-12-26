import type {DesktopSurface} from '../../packages/desktop-contract/index.ts';

export const GITHUB_DEVICE_URL='https://github.com/login/device';
export function githubDeviceAllowed(surface:DesktopSurface):boolean{
 return surface.kind==='main';
}
