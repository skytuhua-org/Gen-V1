import {expect,it} from 'vitest';
import {plainSummary} from '../apps/web/src/plain-summary';

it('trims summaries and removes bold, underline, code markers, and em dashes',()=>{
 expect(plainSummary('  **Tool result · read** — Loaded `manifest` __now__  ')).toBe('Tool result · read: Loaded manifest now');
});

it('preserves single emphasis markers and underscores in filenames',()=>{
 expect(plainSummary('  *single* _value_ file_name.ts  ')).toBe('*single* _value_ file_name.ts');
});
