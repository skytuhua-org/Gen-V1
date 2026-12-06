import {describe,expect,it} from 'vitest';
import {clamp,errorMessage} from '../packages/ui-shell/format-utils';

describe('format-utils',()=>{
  it('uses an Error message and otherwise keeps the caller fallback',()=>{
    expect(errorMessage(new Error('exact failure'),'fallback')).toBe('exact failure');
    expect(errorMessage('not an error','fallback')).toBe('fallback');
  });

  it('clamps values inside inclusive bounds',()=>{
    expect(clamp(4,0,1)).toBe(1);
    expect(clamp(-2,0,1)).toBe(0);
    expect(clamp(.4,0,1)).toBe(.4);
  });
});
