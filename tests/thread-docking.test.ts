import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { createThreadDocking, type DockingWindow } from '../apps/desktop/thread-docking';
import { dockZoneAt } from '../apps/web/src/DockZones';
import type { DesktopDockEvent } from '../packages/desktop-contract';

function fixture() {
  const events: DesktopDockEvent[] = [], raised: string[] = [], cursor = { x: 0, y: 0 };
  const window = (name: string) => {
    const state = { opacity: 1, destroyed: false, minimized: false };
    return { state, isDestroyed: () => state.destroyed, isVisible: () => true, isMinimized: () => state.minimized, getContentBounds: () => ({ x: 100, y: 100, width: 1000, height: 800 }), moveTop: () => { raised.push(name); }, setOpacity: (value: number) => { state.opacity = value; } } satisfies DockingWindow & { state: unknown };
  };
  const main = window('main'), chat = window('chat');
  const docking = createThreadDocking<DockingWindow>({ main: () => main, cursor: () => cursor, zoom: () => 2, send: event => events.push(event) });
  return { events, raised, main, chat, docking, at: (x: number, y: number) => Object.assign(cursor, { x, y }) };
}

it('puts a chat back when its window is dropped on the top of the main window', () => {
  const { events, raised, chat, docking, at } = fixture();
  docking.start(chat);
  at(400, 700); docking.move(chat);
  expect(events).toEqual([{ type: 'drag', x: 150, y: 300 }]);
  expect(chat.state.opacity).toBe(1);
  at(400, 140); docking.move(chat); docking.move(chat);
  // The main window comes forward once, under the chat window, so the place to drop is in sight.
  expect(raised).toEqual(['main', 'chat']);
  expect(chat.state.opacity).toBe(0.6);
  docking.end(chat, 'one');
  expect(events.slice(-2)).toEqual([{ type: 'leave' }, { type: 'drop', threadId: 'one', x: 150, y: 20 }]);
  expect(chat.state.opacity).toBe(1);
});

it('leaves a window alone that is moved elsewhere, moved by the app, or dropped on a hidden main window', () => {
  const { events, main, chat, docking, at } = fixture();
  at(400, 140); docking.move(chat); docking.end(chat, 'one');
  expect(events).toEqual([]);
  docking.start(chat); at(400, 700); docking.move(chat); docking.end(chat, 'one');
  expect(events.map(event => event.type)).toEqual(['drag', 'leave']);
  docking.start(chat); at(20, 20); docking.move(chat); docking.end(chat, 'one');
  main.state.minimized = true; docking.start(chat); at(400, 140); docking.move(chat); docking.end(chat, 'one');
  expect(events).toHaveLength(2);
  main.state.minimized = false; docking.start(chat); docking.move(chat); chat.state.destroyed = true; docking.forget(chat);
  expect(events.at(-1)).toEqual({ type: 'leave' });
});

it('splits the strip into "here" and "beside"', () => {
  const area = { left: 200, width: 800 };
  expect([dockZoneAt(200, 10, area, true), dockZoneAt(599, 10, area, true), dockZoneAt(601, 10, area, true), dockZoneAt(601, 10, area, false)]).toEqual(['main', 'main', 'beside', 'main']);
  // Only where the strip is drawn: not below it, and not over the sidebar.
  expect([dockZoneAt(601, 65, area, true), dockZoneAt(601, -1, area, true), dockZoneAt(100, 10, area, true), dockZoneAt(1001, 10, area, true)]).toEqual([null, null, null, null]);
});

it('keeps the side panel button after the panel, whose title bar would take its clicks', () => {
  const app = readFileSync('apps/web/src/App.tsx', 'utf8');
  expect(app.lastIndexOf('{panelToggle}')).toBeGreaterThan(app.indexOf('className="workspace-tools"'));
  expect(app.split('{panelToggle}')).toHaveLength(2);
});
