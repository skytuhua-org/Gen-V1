import { describe, expect, it } from 'vitest';
import { captureSettingsFocus, restoreSettingsFocus, type SettingsFocusToken } from '../apps/web/src/settings-operations.ts';

class FakeDocument {
  activeElement: unknown = null;
  defaultView = { getComputedStyle: () => ({ visibility: 'visible' }) };
}

class FakeElement {
  nodeType = 1;
  ownerDocument: FakeDocument;
  parent: FakeElement | null = null;
  children: FakeElement[] = [];
  dataset: Record<string, string> = {};
  attrs: Record<string, string>;
  id = '';
  tabIndex = 0;
  disabled = false;
  hidden = false;
  visible = true;
  control = false;
  isConnected = true;
  settingId = '';
  isLayout = false;
  isContent = false;
  dialogOpen = true;
  textContent: string;

  constructor(document: FakeDocument, options: Partial<FakeElement> & { text?: string; aria?: string; role?: string; type?: string } = {}) {
    this.ownerDocument = document;
    this.textContent = options.text ?? '';
    this.attrs = { 'aria-label': options.aria ?? '', role: options.role ?? '', type: options.type ?? '' };
    Object.assign(this, options);
  }

  add(child: FakeElement) { child.parent = this; this.children.push(child); return child; }
  contains(node: FakeElement) { for (let current: FakeElement | null = node; current; current = current.parent) if (current === this) return true; return false; }
  matches(selector: string) { return selector === ':disabled' && this.disabled; }
  focus() { this.ownerDocument.activeElement = this; }
  getClientRects() { return this.visible ? [{}] : []; }
  getAttribute(name: string) { return this.attrs[name] ?? null; }
  closest(selector: string): unknown {
    if (selector === 'dialog[open]') return this.dialogOpen ? {} : null;
    if (selector === '.settings-layout') return this.walk(node => node.isLayout);
    if (selector === '[data-setting-id]') return this.walk(node => Boolean(node.settingId));
    if (selector === '[inert], [hidden], [aria-hidden="true"]') return this.hidden ? this : null;
    return null;
  }
  walk(match: (node: FakeElement) => boolean) { for (let current: FakeElement | null = this; current; current = current.parent) if (match(current)) return current; return null; }
  descendants(result: FakeElement[] = []) { for (const child of this.children) { result.push(child); child.descendants(result); } return result; }
  querySelector(selector: string) {
    if (selector === '.settings-content') return this.descendants().find(node => node.isContent) ?? null;
    const id = /\[data-setting-id="([^"]+)"\]/.exec(selector)?.[1];
    return this.descendants().find(node => node.settingId === id) ?? null;
  }
  querySelectorAll() { return this.descendants().filter(node => node.control); }
}

function fixture() {
  const document = new FakeDocument();
  const root = new FakeElement(document, { isLayout: true, dialogOpen: true });
  const row = root.add(new FakeElement(document, { settingId: 'time-format' }));
  row.dataset.settingId = 'time-format';
  const trigger = row.add(new FakeElement(document, { text: 'System', aria: 'Time format', role: 'combobox', type: 'button', control: true }));
  const content = root.add(new FakeElement(document, { isContent: true, tabIndex: 0 }));
  return { document, root, row, trigger, content };
}

const tokenFor = (root: FakeElement, active: FakeElement) => {
  active.focus();
  return captureSettingsFocus(root as unknown as HTMLElement) as SettingsFocusToken;
};

describe('settings focus restoration fallback order (#3124)', () => {
  it('captures and restores the original enabled control', () => {
    const { root, trigger } = fixture();
    const token = tokenFor(root, trigger);
    expect(token.settingId).toBe('time-format');
    expect(restoreSettingsFocus(root as unknown as HTMLElement, token)).toBe(true);
    expect(trigger.ownerDocument.activeElement).toBe(trigger);
  });

  it('defers instead of falling back while the original control is only temporarily disabled', () => {
    const { root, trigger, content } = fixture();
    const token = tokenFor(root, trigger);
    trigger.disabled = true;
    expect(restoreSettingsFocus(root as unknown as HTMLElement, token)).toBe(false);
    expect(trigger.ownerDocument.activeElement).not.toBe(content);
  });

  it('focuses a same-key replacement control in the owning settings row', () => {
    const { root, row, trigger } = fixture();
    const token = tokenFor(root, trigger);
    trigger.parent = null; row.children = [];
    const replacement = row.add(new FakeElement(trigger.ownerDocument, { text: 'System', aria: 'Time format', role: 'combobox', type: 'button', control: true }));
    expect(restoreSettingsFocus(root as unknown as HTMLElement, token, true)).toBe(true);
    expect(trigger.ownerDocument.activeElement).toBe(replacement);
  });

  it('falls back to the first usable control in the owning row when the key changed', () => {
    const { root, row, trigger } = fixture();
    const token = tokenFor(root, trigger);
    trigger.parent = null; row.children = [];
    const replacement = row.add(new FakeElement(trigger.ownerDocument, { text: '12 hour', aria: 'Different control', role: 'combobox', type: 'button', control: true }));
    expect(restoreSettingsFocus(root as unknown as HTMLElement, token, true)).toBe(true);
    expect(trigger.ownerDocument.activeElement).toBe(replacement);
  });

  it('focuses the row container when it is focusable and no control is usable', () => {
    const { root, row, trigger } = fixture();
    const token = tokenFor(root, trigger);
    trigger.parent = null; row.children = [];
    row.tabIndex = 0;
    expect(restoreSettingsFocus(root as unknown as HTMLElement, token, true)).toBe(true);
    expect(trigger.ownerDocument.activeElement).toBe(row);
  });

  it('falls back to the settings content when the owning row is removed', () => {
    const { root, row, trigger, content } = fixture();
    const token = tokenFor(root, trigger);
    row.parent = null; root.children = root.children.filter(child => child !== row);
    expect(restoreSettingsFocus(root as unknown as HTMLElement, token, true)).toBe(true);
    expect(trigger.ownerDocument.activeElement).toBe(content);
  });

  it('does not restore into a closed dialog', () => {
    const { root, trigger } = fixture();
    const token = tokenFor(root, trigger);
    root.dialogOpen = false;
    trigger.ownerDocument.activeElement = null;
    expect(restoreSettingsFocus(root as unknown as HTMLElement, token, true)).toBe(false);
    expect(trigger.ownerDocument.activeElement).not.toBe(trigger);
  });
});
