import {describe, expect, it} from 'vitest';
import {
  attentionCommandSchema,
  attentionDeliverySchema,
  attentionItemSchema,
} from '../packages/contracts/attention.ts';

const item = {
  id: 'attention-1',
  threadId: 'thread-1',
  projectId: 'project-1',
  kind: 'request' as const,
  title: 'Review requested',
  summary: 'A reviewer decision is needed.',
  state: 'needs-review' as const,
  createdAt: '2026-12-02T12:00:00.000Z',
  updatedAt: '2026-12-02T12:01:00.000Z',
  read: false,
  popupDismissed: false,
  actionable: true,
  notificationKey: 'thread-1:request-1:1',
  destination: {
    threadId: 'thread-1',
    projectId: 'project-1',
    requestId: 'request-1',
    operationId: 'operation-1',
  },
};

const preferences = {
  threadNotifications: 'both' as const,
  inAppNotifications: true,
  volume: 0.5,
  preview: 'full' as const,
  quietHours: {enabled: true, start: '22:00', end: '08:00'},
};

describe('attentionItemSchema', () => {
  it('accepts boundary-valid items and destination identities', () => {
    const longIdentity = 'a' + 'b'.repeat(999);
    expect(attentionItemSchema.safeParse({
      ...item,
      id: longIdentity,
      threadId: longIdentity,
      projectId: longIdentity,
      title: 't'.repeat(200),
      summary: 's'.repeat(2000),
      notificationKey: 'n'.repeat(1200),
      destination: {
        threadId: longIdentity,
        projectId: longIdentity,
        requestId: longIdentity,
        operationId: longIdentity,
      },
    }).success).toBe(true);
    expect(attentionItemSchema.safeParse({
      ...item,
      projectId: undefined,
      title: '',
      summary: '',
      destination: {threadId: 'thread-1'},
    }).success).toBe(true);
    expect(attentionItemSchema.safeParse({
      ...item,
      id: 'a:b_c.d-e',
      threadId: 'a:b_c.d-e',
      destination: {threadId: 'a:b_c.d-e'},
    }).success).toBe(true);
  });

  it('accepts every documented item kind and state', () => {
    for (const kind of ['request', 'operation', 'thread-completed', 'thread-failed'] as const)
      expect(attentionItemSchema.safeParse({...item, kind}).success).toBe(true);
    for (const state of ['needs-input', 'needs-review', 'completed', 'failed', 'resolved'] as const)
      expect(attentionItemSchema.safeParse({...item, state}).success).toBe(true);
  });

  it('rejects malformed identities, enums, timestamps, booleans and stray keys', () => {
    for (const bad of [
      {...item, id: ''},
      {...item, id: 'a'.repeat(1001)},
      {...item, id: '-leading-punctuation'},
      {...item, id: 'has space'},
      {...item, threadId: '.leading-punctuation'},
      {...item, kind: 'message'},
      {...item, state: 'open'},
      {...item, title: 't'.repeat(201)},
      {...item, summary: 's'.repeat(2001)},
      {...item, createdAt: 'not-a-date'},
      {...item, updatedAt: '2026-12-02 12:01:00'},
      {...item, updatedAt: '2026-13-45T99:99:99Z'},
      {...item, read: 'false'},
      {...item, popupDismissed: 0},
      {...item, actionable: null},
      {...item, notificationKey: ''},
      {...item, notificationKey: 'n'.repeat(1201)},
      {...item, extra: true},
    ]) expect(attentionItemSchema.safeParse(bad).success).toBe(false);
  });

  it('rejects malformed destination identities and stray destination keys', () => {
    for (const destination of [
      {},
      {...item.destination, threadId: ''},
      {...item.destination, threadId: ':leading-punctuation'},
      {...item.destination, requestId: 'has space'},
      {...item.destination, operationId: 'x'.repeat(1001)},
      {...item.destination, extra: true},
    ]) expect(attentionItemSchema.safeParse({...item, destination}).success).toBe(false);
  });
});

describe('attentionCommandSchema', () => {
  it('accepts every documented command type', () => {
    for (const type of ['read', 'unread', 'dismiss-popup'] as const)
      expect(attentionCommandSchema.safeParse({id: 'command-1', eventId: 'attention-1', type}).success).toBe(true);
  });

  it('rejects malformed identities, command types and stray keys', () => {
    const command = {id: 'command-1', eventId: 'attention-1', type: 'read' as const};
    for (const bad of [
      {...command, id: ''},
      {...command, id: '-leading-punctuation'},
      {...command, eventId: 'has space'},
      {id: 'command-1', type: 'read'},
      {...command, type: 'approve'},
      {...command, extra: true},
    ]) expect(attentionCommandSchema.safeParse(bad).success).toBe(false);
  });
});

describe('attentionDeliverySchema', () => {
  it('accepts the maximum thirty items and preference boundaries', () => {
    const items = Array.from({length: 30}, (_, index) => ({...item, id: `attention-${index}`}));
    expect(attentionDeliverySchema.safeParse({items, preferences}).success).toBe(true);
    expect(attentionDeliverySchema.safeParse({items: [], preferences}).success).toBe(true);
    for (const volume of [0, 1]) {
      expect(attentionDeliverySchema.safeParse({
        items: [item],
        preferences: {...preferences, volume},
      }).success).toBe(true);
    }
    for (const quietHours of [
      {enabled: false, start: '00:00', end: '23:59'},
      {enabled: true, start: '23:59', end: '00:00'},
    ]) {
      expect(attentionDeliverySchema.safeParse({
        items: [item],
        preferences: {...preferences, quietHours},
      }).success).toBe(true);
    }
  });

  it('accepts every documented notification and preview mode', () => {
    for (const threadNotifications of ['off', 'notifications', 'sound', 'both'] as const) {
      expect(attentionDeliverySchema.safeParse({
        items: [item],
        preferences: {...preferences, threadNotifications},
      }).success).toBe(true);
    }
    for (const preview of ['full', 'title', 'private'] as const) {
      expect(attentionDeliverySchema.safeParse({
        items: [item],
        preferences: {...preferences, preview},
      }).success).toBe(true);
    }
  });

  it('rejects overflow items, invalid preference values and malformed quiet hours', () => {
    const overflow = Array.from({length: 31}, (_, index) => ({...item, id: `attention-${index}`}));
    for (const bad of [
      {items: overflow, preferences},
      {items: [item], preferences: {...preferences, threadNotifications: 'mentions'}},
      {items: [item], preferences: {...preferences, inAppNotifications: 'true'}},
      {items: [item], preferences: {...preferences, volume: -0.1}},
      {items: [item], preferences: {...preferences, volume: 1.1}},
      {items: [item], preferences: {...preferences, volume: Number.NaN}},
      {items: [item], preferences: {...preferences, volume: Number.POSITIVE_INFINITY}},
      {items: [item], preferences: {...preferences, preview: 'hidden'}},
      {items: [item], preferences: {...preferences, quietHours: {enabled: true, start: '24:00', end: '08:00'}}},
      {items: [item], preferences: {...preferences, quietHours: {enabled: true, start: '22:60', end: '08:00'}}},
      {items: [item], preferences: {...preferences, quietHours: {enabled: true, start: '7:00', end: '08:00'}}},
      {items: [item], preferences: {...preferences, quietHours: {enabled: true, start: '22:00', end: '7:30'}}},
      {items: [item], preferences: {...preferences, quietHours: {enabled: true, start: '22-00', end: '07:30'}}},
      {items: [item], preferences: {...preferences, quietHours: {enabled: 'yes', start: '22:00', end: '07:30'}}},
      {items: [item], preferences: {...preferences, quietHours: {enabled: true, start: '22:00', end: '08:00', extra: true}}},
      {items: [item]},
      {items: [item], preferences: {...preferences, extra: true}},
      {items: [item], preferences, extra: true},
    ]) expect(attentionDeliverySchema.safeParse(bad).success).toBe(false);
  });
});
