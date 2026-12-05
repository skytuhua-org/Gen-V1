import {expect, it} from 'vitest';
import {formatMessageDateTime, formatMessageTime} from '../apps/web/src/message-meta';

// #1282 repair: visible message times are absolute local clock times in the
// user's selected hour cycle, never relative age text.
it('formats minute-precision local clock time for 12h and 24h preferences', () => {
 expect(formatMessageTime('2026-11-20T15:42:00','12h','en-US')).toBe('3:42 PM');
 expect(formatMessageTime('2026-11-20T15:42:00','24h','en-US')).toBe('15:42');
 expect(formatMessageTime('2026-11-20T15:42:00','system','en-US')).toBe('3:42 PM');
});
it('keeps messages older than 24 hours clock-only instead of relative or date-prefixed text', () => {
 expect(formatMessageTime('2025-11-19T15:42:00','24h','en-US')).toBe('15:42');
});
it('exposes a full local date-time for hover and accessible naming', () => {
 const full=formatMessageDateTime('2026-11-20T15:42:00','12h','en-US');
 expect(full).toContain('Friday');
 expect(full).toContain('November 20, 2026');
 expect(full).toContain('3:42 PM');
});
it('returns empty on missing or unparseable input', () => {
 expect(formatMessageTime('','24h','en-US')).toBe('');
 expect(formatMessageTime('not a date','24h','en-US')).toBe('');
 expect(formatMessageDateTime('','24h','en-US')).toBe('');
});
