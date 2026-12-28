import {describe,expect,it} from 'vitest';
import {clamp,errorMessage,NOT_ANSWERING} from '../packages/ui-shell/format-utils';

describe('format-utils',()=>{
  it('uses an Error message and otherwise keeps the caller fallback',()=>{
    expect(errorMessage(new Error('exact failure'),'fallback')).toBe('exact failure');
    expect(errorMessage('not an error','fallback')).toBe('fallback');
  });

  it('says in plain words that the app does not answer',()=>{
    expect(errorMessage(new TypeError('Failed to fetch'),'fallback')).toBe(NOT_ANSWERING);
    expect(errorMessage(new TypeError('x is not a function'),'fallback')).toBe('x is not a function');
  });

  it('clamps values inside inclusive bounds',()=>{
    expect(clamp(4,0,1)).toBe(1);
    expect(clamp(-2,0,1)).toBe(0);
    expect(clamp(.4,0,1)).toBe(.4);
  });
});
