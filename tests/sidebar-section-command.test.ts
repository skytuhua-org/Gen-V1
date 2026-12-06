import { expect, it } from 'vitest';
import { sidebarSectionCommandResult } from '../apps/web/src/sidebar-section-command';

it('returns the section command result after refreshing navigation', async () => {
  const events: string[] = [];
  const section = { id: 'sec_created', name: 'Reviews' };
  const result = await sidebarSectionCommandResult(
    async (type, payload) => {
      events.push(`command:${type}:${payload.name}`);
      return { commandId: 'cmd_1', eventSeq: 1, result: section };
    },
    async () => { events.push('refresh'); },
    'sidebar.section.create',
    { name: 'Reviews' },
  );
  expect(result).toBe(section);
  expect(events).toEqual(['command:sidebar.section.create:Reviews', 'refresh']);
});

it('does not refresh when the section command fails', async () => {
  let refreshed = false;
  await expect(sidebarSectionCommandResult(
    async () => { throw new Error('command failed'); },
    () => { refreshed = true; },
    'sidebar.section.create',
    { name: 'Reviews' },
  )).rejects.toThrow('command failed');
  expect(refreshed).toBe(false);
});
