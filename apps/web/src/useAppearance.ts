import { useEffect } from 'react';
import { PROJECT_ACCENT_INK, PROJECT_PALETTE, accentInk, getPreferences, type UiPreferences } from '../../../packages/contracts/preferences.ts';
import './appearance.css';

export type AppearancePreferences = Pick<UiPreferences, 'appearanceAccent' | 'backgroundStyle' | 'backgroundImage' | 'backgroundOpacity'> & Partial<UiPreferences>;
export type Theme = 'system' | 'light' | 'dark';

const FIXED_INTERFACE_FONT = '"Inter Variable", sans-serif';
const FIXED_PROMPT_FONT = 'inherit';
const FIXED_CODE_FONT = 'monospace';
const FIXED_UI_FONT_SIZE = 13;
const FIXED_CHAT_FONT_SIZE = 14;
const FIXED_CODE_FONT_SIZE = 13;
const FIXED_CONTROL_RADIUS = 6;
const FIXED_MOTION_SPEED = 1;
const FIXED_MOTION_DURATION = 220;
const FIXED_BACKGROUND_OPACITY = 0.18;

export function applyTheme(theme: Theme): void {
  document.documentElement.dataset.theme = theme === 'system'
    ? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light')
    : theme;
}

/** Applies kept appearance preferences and fixed values for deleted preferences. */
export function applyAppearance(preferences: AppearancePreferences): void {
  const parsed = getPreferences({ preferences });
  const root = document.documentElement;
  root.dataset.appearanceAccent = parsed.appearanceAccent;
  root.dataset.workspaceBackground = 'solid';
  root.style.setProperty('--project-accent', PROJECT_PALETTE[parsed.appearanceAccent]);
  const solid = PROJECT_ACCENT_INK[parsed.appearanceAccent];
  root.style.setProperty('--project-accent-ink', solid);
  root.style.setProperty('--accent-ink', accentInk(solid));
  root.dataset.density = parsed.density;
  root.dataset.motion = parsed.motion;
  root.style.setProperty('--control-radius', FIXED_CONTROL_RADIUS + 'px');
  root.style.setProperty('--chat-font-size', FIXED_CHAT_FONT_SIZE + 'px');
  root.style.setProperty('--code-font-size', FIXED_CODE_FONT_SIZE + 'px');
  root.style.setProperty('--motion-speed', String(FIXED_MOTION_SPEED));
  root.style.setProperty('--settings-row-height', ({ compact: 32, comfortable: 36, touch: 44 }[parsed.density]) + 'px');
  root.style.setProperty('--appearance-interface-font', FIXED_INTERFACE_FONT);
  for (const shell of root.querySelectorAll<HTMLElement>('.app-shell')) {
    shell.dataset.chatWidth = parsed.chatWidth;
    shell.dataset.contrast = parsed.contrast;
    shell.dataset.wordWrap = String(parsed.wordWrap);
    shell.dataset.panelAnimations = String(parsed.motion === 'system');
    shell.style.setProperty('--interface-font', FIXED_INTERFACE_FONT);
    shell.style.setProperty('--interface-font-size', FIXED_UI_FONT_SIZE + 'px');
    shell.style.setProperty('--prompt-font', FIXED_PROMPT_FONT);
    shell.style.setProperty('--code-font', FIXED_CODE_FONT);
    shell.style.setProperty('--panel-motion', (parsed.motion === 'system' ? FIXED_MOTION_DURATION : 0) + 'ms');
  }
  const timings = { hover: 120, press: 80, 'panel-enter': 220, 'panel-exit': 180, tab: 140, insert: 180, remove: 140, stagger: 30, status: 160, success: 240, 'popup-enter': 180, 'popup-exit': 140, 'toast-enter': 200, 'toast-exit': 160, 'tooltip-enter': 160, 'tooltip-exit': 120 };
  for (const [name, duration] of Object.entries(timings)) {
    root.style.setProperty('--ui-motion-' + name, (parsed.motion === 'off' ? 0 : duration) + 'ms');
  }
  root.style.setProperty('--workspace-image-opacity', String(FIXED_BACKGROUND_OPACITY));
  root.style.setProperty('--workspace-image', 'none');
}

export function useAppearance(preferences: UiPreferences): void {
  const fields = ['appearanceAccent', 'density', 'chatWidth', 'wordWrap', 'contrast', 'motion', 'diffColors'] as const;
  const key = JSON.stringify(fields.map(field => preferences[field]));
  useEffect(() => { applyAppearance(preferences); }, [key]);
}
