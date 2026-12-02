import {describe,expect,it} from 'vitest';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {hideWhitespacePair,WorkspaceLauncher} from '../apps/web/src/WorkspacePanelBodies';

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

describe('hideWhitespacePair',()=>{
  it('keeps inserted lines aligned instead of treating every shifted line as changed',()=>{
    expect(hideWhitespacePair('a\nb\nc','a\nb\nx\nc')).toEqual({before:'',after:'x'});
  });
  it('filters lines that differ only by whitespace',()=>{
    expect(hideWhitespacePair('a b\nnext','ab\nnext')).toEqual({before:'',after:''});
  });
  it('keeps an insertion at the top from shifting the whole comparison',()=>{
    expect(hideWhitespacePair('a\nb','z\na\nb')).toEqual({before:'',after:'z'});
  });
});
