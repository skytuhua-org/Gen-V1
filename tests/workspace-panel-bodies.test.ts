import {describe,expect,it} from 'vitest';
import {hideWhitespacePair} from '../apps/web/src/WorkspacePanelBodies';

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
