import { useEffect } from 'react';
import { PROJECT_ACCENT_INK, PROJECT_PALETTE, accentInk, getPreferences, type UiPreferences } from '../../../packages/contracts/preferences.ts';
import './appearance.css';

export type AppearancePreferences = Pick<UiPreferences, 'appearanceAccent'> & Partial<UiPreferences>;

/** Applies the kept appearance preferences. Fonts, sizes, radius and speed are fixed; saved values for them are ignored. */
export function applyAppearance(preferences: AppearancePreferences): void {
  const parsed = getPreferences({ preferences });
  const root = document.documentElement;
  root.dataset.appearanceAccent = parsed.appearanceAccent;
  root.style.setProperty('--project-accent', PROJECT_PALETTE[parsed.appearanceAccent]);
  const solid = PROJECT_ACCENT_INK[parsed.appearanceAccent];
  root.style.setProperty('--project-accent-ink', solid);
  root.style.setProperty('--accent-ink', accentInk(solid));
  root.dataset.density = parsed.density;
  root.dataset.motion = parsed.motion;
  root.style.setProperty('--control-radius', '6px');
  root.style.setProperty('--chat-font-size', '14px');
  root.style.setProperty('--code-font-size', '13px');
  root.style.setProperty('--motion-speed', '1');
  root.style.setProperty('--settings-row-height', ({compact:32,comfortable:36,touch:44}[parsed.density]) + 'px');
  const interfaceFont = '"Inter Variable", sans-serif';
  root.style.setProperty('--appearance-interface-font', interfaceFont);
  for (const shell of root.querySelectorAll<HTMLElement>('.app-shell')) {
    shell.dataset.chatWidth = parsed.chatWidth;
    shell.dataset.contrast = parsed.contrast;
    shell.dataset.wordWrap = String(parsed.wordWrap);
    shell.dataset.panelAnimations = String(parsed.motion === 'system');
    shell.style.setProperty('--interface-font', interfaceFont);
    shell.style.setProperty('--interface-font-size', '13px');
    shell.style.setProperty('--prompt-font', 'inherit');
    shell.style.setProperty('--code-font', 'monospace');
    shell.style.setProperty('--panel-motion', parsed.motion === 'system' ? '220ms' : '0ms');
  }
  const timings = {hover:120,press:80,'panel-enter':220,'panel-exit':180,tab:140,insert:180,remove:140,stagger:30,status:160,success:240,'popup-enter':180,'popup-exit':140,'toast-enter':200,'toast-exit':160,'tooltip-enter':160,'tooltip-exit':120};
  for (const [name, duration] of Object.entries(timings)) root.style.setProperty('--ui-motion-' + name, (parsed.motion === 'off' ? 0 : duration) + 'ms');
}

export function useAppearance(preferences: UiPreferences): void {
  const fields=['appearanceAccent','density','chatWidth','wordWrap','contrast','motion'] as const;
  const key = JSON.stringify(fields.map(field=>preferences[field]));
  useEffect(() => { applyAppearance(preferences); }, [key]);
}
