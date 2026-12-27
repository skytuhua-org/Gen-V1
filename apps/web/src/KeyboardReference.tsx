import {useId} from 'react';
import type {UiPreferences} from '../../../packages/contracts/preferences';
import {KEYBOARD_BINDINGS, KEYBOARD_SCOPES, resolveKeyboardBindings, shortcutPlatform, type ShortcutPlatform} from './keyboard-bindings';

/** Read-only list of KEYBOARD_BINDINGS, minus the shortcuts that Settings lets people edit. */
export function KeyboardReference({keybindings, platform = shortcutPlatform(), exclude = []}: {keybindings: UiPreferences['keybindings']; platform?: ShortcutPlatform; exclude?: readonly (keyof UiPreferences['keybindings'])[]}) {
  const id = useId(), hidden = new Set(KEYBOARD_BINDINGS.filter(binding => binding.scope === 'System' || (binding.preference && exclude.includes(binding.preference))).map(binding => binding.id));
  const rows = resolveKeyboardBindings(keybindings, platform).filter(row => !hidden.has(row.id));
  return <section className="settings-section settings-shortcuts" aria-labelledby={id}>
    <div className="settings-section-header"><h2 id={id} className="settings-section-heading">Other shortcuts</h2></div>
    <div className="settings-box">
      {KEYBOARD_SCOPES.map(scope => {
        const group = rows.filter(row => row.scope === scope);
        return group.length ? <div key={scope} className="settings-shortcuts-group"><h3>{scope}</h3>{group.map(row => <div key={row.id} className="settings-shortcuts-row" data-binding-id={row.id}><span className="settings-shortcuts-label">{row.label}{row.hint ? <small>{row.hint}</small> : null}</span><span className="settings-shortcuts-keys">{row.keys.map((key, index) => <kbd key={`${index}-${key}`}>{key}</kbd>)}</span></div>)}</div> : null;
      })}
    </div>
  </section>;
}
