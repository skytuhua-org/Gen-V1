import type { CSSProperties, ReactNode } from 'react';
import { Check } from 'lucide-react';
import { PROJECT_PALETTE, type ProjectAccent, type UiPreferences } from '../../../packages/contracts/preferences';
import type { Theme } from '../../../packages/contracts/settings-transfer';
import { Select } from '../../../packages/ui-shell/Select';
import { PickerGroup } from './PickerGroup';
import './appearance-settings.css';

function AppearanceRow({ id, label, children }: { id: string; label: string; children: ReactNode }) {
  return <section className="settings-row" data-setting-id={id}><div className="settings-row-copy"><h2>{label}</h2></div><div className="settings-row-control">{children}</div></section>;
}

/** Every change saves at once; the accepted settings then restyle the app through useAppearance. */
export function AppearanceSettings({ preferences, theme, busy, save, advanced }: { preferences: UiPreferences; theme: Theme; busy: boolean; save: (patch: Partial<UiPreferences>, theme?: Theme) => Promise<boolean>; advanced: (children: ReactNode) => ReactNode }) {
  const choices = (id: string, key: keyof UiPreferences, label: string, options: readonly (readonly [string, string])[]) => <AppearanceRow id={id} label={label}><Select aria-label={label} value={String(preferences[key])} disabled={busy} options={options.map(([value, text]) => ({ value, label: text }))} onValueChange={value => void save({ [key]: value })}/></AppearanceRow>;
  const toggle = (id: string, label: string, checked: boolean, patch: Partial<UiPreferences>) => <AppearanceRow id={id} label={label}><button type="button" role="switch" className="settings-switch" aria-label={label} aria-checked={checked} aria-disabled={busy || undefined} onClick={() => { if (!busy) void save(patch); }}><span/></button></AppearanceRow>;
  return <div className="appearance-settings"><div className="settings-box">
    <AppearanceRow id="appearance-theme" label="Theme"><Select aria-label="Theme" disabled={busy} value={theme} options={[{ value: 'dark', label: 'Dark' }, { value: 'light', label: 'Light' }, { value: 'system', label: 'System' }]} onValueChange={value => void save({}, value as Theme)}/></AppearanceRow>
    <AppearanceRow id="appearance-appearanceAccent" label="Accent"><PickerGroup className="color-swatches" label="Accent" value={preferences.appearanceAccent} pending={busy}
      options={Object.entries(PROJECT_PALETTE).map(([name,color])=>({
        id:name,label:`${name} accent`,className:'color-swatch',style:{'--swatch':color} as CSSProperties,
        content:preferences.appearanceAccent === name && <Check size={12} aria-hidden="true"/>,
      }))} onChange={name=>void save({appearanceAccent:name as ProjectAccent})}/></AppearanceRow>
    {choices('appearance-density', 'density', 'Density', [['compact', 'Compact'], ['comfortable', 'Comfortable'], ['touch', 'Touch']])}
    {choices('chat-width', 'chatWidth', 'Chat width', [['comfortable', 'Narrow (680 px)'], ['wide', 'Wide (760 px)'], ['full', 'Full width']])}</div>
    {advanced(<>
      {choices('appearance-motion', 'motion', 'Motion', [['system', 'System'], ['reduced', 'Reduced'], ['off', 'Off']])}
      {toggle('appearance-contrast', 'High contrast', preferences.contrast === 'high', { contrast: preferences.contrast === 'high' ? 'normal' : 'high' })}
      {choices('diff-color-scheme', 'diffColors', 'Diff colors', [['red-green', 'Red and green'], ['blue-orange', 'Blue and orange']])}
      {toggle('word-wrap', 'Code line wrap', preferences.wordWrap, { wordWrap: !preferences.wordWrap })}
    </>)}
  </div>;
}
