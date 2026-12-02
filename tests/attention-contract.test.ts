import {describe, expect, it} from 'vitest';
import {attentionItemSchema, attentionCommandSchema, attentionDeliverySchema} from '../packages/contracts/attention.ts';

const item = {
  id: 'evt-1',
  threadId: 'thread-1',
  kind: 'request' as const,
  title: 'Approval needed',
  summary: 'An operation is waiting for review.',
  state: 'needs-input' as const,
  createdAt: '2026-12-02T12:00:00.000Z',
  updatedAt: '2026-12-02T12:30:00.000Z',
  read: false,
  popupDismissed: false,
  actionable: true,
  notificationKey: 'thread-1:evt-1',
  destination: {threadId: 'thread-1'},
};

describe('attentionItemSchema', () => {
  it('accepts a minimal item and a fully populated item', () => {
    expect(attentionItemSchema.safeParse(item).success).toBe(true);
    expect(attentionItemSchema.safeParse({
      ...item,
      projectId: 'project-1',
      destination: {threadId: 'thread-1', projectId: 'project-1', requestId: 'req-1', operationId: 'op-1'},
    }).success).toBe(true);
  });

  it('accepts every documented kind and state', () => {
    for (const kind of ['request', 'operation', 'thread-completed', 'thread-failed'] as const) {
      expect(attentionItemSchema.safeParse({...item, kind}).success).toBe(true);
    }
    for (const state of ['needs-input', 'needs-review', 'completed', 'failed', 'resolved'] as const) {
      expect(attentionItemSchema.safeParse({...item, state}).success).toBe(true);
    }
  });

  it('rejects malformed identities, enums, timestamps and strict keys', () => {
    for (const bad of [
      {...item, id: ''},
      {...item, id: '-leading-dash'},
      {...item, id: ':leading-colon'},
      {...item, id: '.leading-dot'},
      {...item, id: 'x'.repeat(1001)},
      {...item, threadId: '_leading-underscore'},
      {...item, kind: 'unknown'},
      {...item, state: 'Needs-Input'},
      {...item, createdAt: 'not-a-date'},
      {...item, updatedAt: '2026-13-45T99:99:99Z'},
      {...item, title: 'x'.repeat(201)},
      {...item, summary: 'x'.repeat(2001)},
      {...item, notificationKey: ''},
      {...item, notificationKey: 'x'.repeat(1201)},
      {...item, read: 'false'},
      {...item, extra: true},
      {...item, destination: {...item.destination, extra: true}},
      {...item, destination: {threadId: ''}},
    ]) expect(attentionItemSchema.safeParse(bad).success).toBe(false);
  });

  it('accepts boundary-valid lengths and identity punctuation', () => {
    expect(attentionItemSchema.safeParse({
      ...item,
      id: 'a' + 'b'.repeat(999),
      title: 'x'.repeat(200),
      summary: 'x'.repeat(2000),
      notificationKey: 'x'.repeat(1200),
    }).success).toBe(true);
    expect(attentionItemSchema.safeParse({...item, id: 'a:b_c.d-e'}).success).toBe(true);
  });
});

describe('attentionCommandSchema', () => {
  const command = {id: 'cmd-1', eventId: 'evt-1', type: 'read' as const};

  it('accepts every documented command type', () => {
    for (const type of ['read', 'unread', 'dismiss-popup'] as const) {
      expect(attentionCommandSchema.safeParse({...command, type}).success).toBe(true);
    }
  });

  it('rejects malformed commands', () => {
    for (const bad of [
      {...command, type: 'delete'},
      {...command, id: ''},
      {...command, eventId: '-bad'},
      {...command, extra: true},
      {id: 'cmd-1', type: 'read'},
    ]) expect(attentionCommandSchema.safeParse(bad).success).toBe(false);
  });
});

describe('attentionDeliverySchema', () => {
  const preferences = {
    threadNotifications: 'both' as const,
    inAppNotifications: true,
    volume: 0.5,
    preview: 'full' as const,
    quietHours: {enabled: true, start: '22:00', end: '07:30'},
  };
  const delivery = {items: [attentionItemSchema.parse(item)], preferences};

  it('accepts a valid delivery and boundary item counts', () => {
    expect(attentionDeliverySchema.safeParse(delivery).success).toBe(true);
    expect(attentionDeliverySchema.safeParse({...delivery, items: []}).success).toBe(true);
    expect(attentionDeliverySchema.safeParse({...delivery, items: Array.from({length: 30}, () => attentionItemSchema.parse(item))}).success).toBe(true);
  });

  it('rejects more than 30 items and malformed preference values', () => {
    for (const bad of [
      {...delivery, items: Array.from({length: 31}, () => attentionItemSchema.parse(item))},
      {...delivery, preferences: {...preferences, threadNotifications: 'loud'}},
      {...delivery, preferences: {...preferences, volume: -0.1}},
      {...delivery, preferences: {...preferences, volume: 1.1}},
      {...delivery, preferences: {...preferences, volume: Number.NaN}},
      {...delivery, preferences: {...preferences, volume: Number.POSITIVE_INFINITY}},
      {...delivery, preferences: {...preferences, preview: 'none'}},
      {...delivery, preferences: {...preferences, inAppNotifications: 'yes'}},
      {...delivery, preferences: {...preferences, extra: true}},
      {items: delivery.items},
    ]) expect(attentionDeliverySchema.safeParse(bad).success).toBe(false);
  });

  it('accepts boundary-valid volume and quiet-hours values', () => {
    for (const patch of [
      {volume: 0},
      {volume: 1},
    ]) expect(attentionDeliverySchema.safeParse({...delivery, preferences: {...preferences, ...patch}}).success).toBe(true);
    for (const quietHours of [
      {enabled: false, start: '00:00', end: '23:59'},
      {enabled: true, start: '09:05', end: '17:45'},
    ]) expect(attentionDeliverySchema.safeParse({...delivery, preferences: {...preferences, quietHours}}).success).toBe(true);
  });

  it('rejects malformed quiet-hours times', () => {
    for (const quietHours of [
      {enabled: true, start: '24:00', end: '07:30'},
      {enabled: true, start: '22:00', end: '12:60'},
      {enabled: true, start: '9:00', end: '17:00'},
      {enabled: true, start: '22:00', end: '7:30'},
      {enabled: true, start: '22-00', end: '07:30'},
      {enabled: true, start: '22:00', end: '0730'},
      {enabled: 'yes', start: '22:00', end: '07:30'},
    ]) expect(attentionDeliverySchema.safeParse({...delivery, preferences: {...preferences, quietHours}}).success).toBe(false);
  });
});
