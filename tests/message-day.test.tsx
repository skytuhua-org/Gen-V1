import { createElement, Fragment } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ConversationDayDivider, dayBreaks } from '../apps/web/src/message-day';

// #1282: day grouping and neutral day-divider markup.

describe('dayBreaks', () => {
  const row = (createdAt: string | undefined) => ({ createdAt });
  const at = (rows: { createdAt?: string }[]) => dayBreaks(rows, item => item.createdAt);
  it('returns no headers when visible rows span a single local day', () => {
    expect(at([row('2026-11-20T09:00:00'), row('2026-11-20T15:00:00'), row('2026-11-20T23:00:00')])).toEqual([]);
  });
  it('marks each new local day when rows span three days', () => {
    expect(at([row('2026-11-18T10:00:00'), row('2026-11-19T10:00:00'), row('2026-11-19T12:00:00'), row('2026-11-20T10:00:00')])).toEqual([
      { dayKey: '2026-11-18', beforeIndex: 0 },
      { dayKey: '2026-11-19', beforeIndex: 1 },
      { dayKey: '2026-11-20', beforeIndex: 3 },
    ]);
  });
  it('keeps rows with invalid times inside the previous day', () => {
    expect(at([row('2026-11-19T10:00:00'), row(''), row('not-a-date'), row('2026-11-20T10:00:00')])).toEqual([
      { dayKey: '2026-11-19', beforeIndex: 0 },
      { dayKey: '2026-11-20', beforeIndex: 3 },
    ]);
  });
  it('does not let leading invalid rows form their own group', () => {
    expect(at([row(''), row(undefined), row('2026-11-19T10:00:00'), row('2026-11-20T10:00:00')])).toEqual([
      { dayKey: '2026-11-19', beforeIndex: 2 },
      { dayKey: '2026-11-20', beforeIndex: 3 },
    ]);
  });
  it('returns no headers when every time is invalid', () => {
    expect(at([row(''), row('not-a-date'), row(undefined)])).toEqual([]);
  });
});

describe('ConversationDayDivider', () => {
  it('renders a labelled separator with the day key and relative label', () => {
    const html = renderToStaticMarkup(createElement(ConversationDayDivider, { dayKey: '2026-11-20', now: new Date(2026, 10, 21, 12, 0) }));
    expect(html).toContain('role="separator"');
    expect(html).toContain('aria-label="Friday, November 20, 2026"');
    expect(html).toContain('data-day="2026-11-20"');
    expect(html).toContain('>Yesterday<');
  });
  it('renders before message rows without changing row markup', () => {
    const html = renderToStaticMarkup(createElement(Fragment, {}, createElement(ConversationDayDivider, { dayKey: '2026-11-21', now: new Date(2026, 10, 21, 12, 0) }), createElement('div', { className: 'message message-user' }, createElement('div', { className: 'message-content' }, 'Hi'))));
    expect(html.indexOf('data-day')).toBeLessThan(html.indexOf('message-content'));
    expect(html).toContain('>Today<');
  });
});
