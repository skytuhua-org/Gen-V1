import {describe,expect,it} from 'vitest';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {WorkspaceLauncher} from '../apps/web/src/WorkspacePanelBodies';

describe('WorkspaceLauncher',()=>{
  it('renders a leading icon in the Memory and Plan launcher rows',()=>{
    const html=renderToStaticMarkup(createElement(WorkspaceLauncher));
    for(const label of ['Memory','Plan']){
      const match=html.match(new RegExp(`<button[^>]*aria-label="${label}"[^>]*>(.*?)<span>`));
      expect(match,label).not.toBeNull();
      expect(match?.[1],label).toContain('<svg');
    }
  });
});
