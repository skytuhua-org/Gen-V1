import { useId } from 'react';
import type { UiPreferences } from '../../../packages/contracts/preferences';
import { KEYBOARD_BINDINGS, KEYBOARD_SCOPES, resolveKeyboardBindings, shortcutPlatform, type ShortcutPlatform } from './keyboard-bindings';

export function KeyboardReference({
  keybindings,
  platform = shortcutPlatform(),
  excludePreferences = [],
}: {
  keybindings: UiPreferences['keybindings'];
  platform?: ShortcutPlatform;
  excludePreferences?: readonly (keyof UiPreferences['keybindings'])[];
}) {
  const id = useId();
  const excludedIds = new Set(
    KEYBOARD_BINDINGS
      .filter(binding => binding.scope === 'System' || (binding.preference && excludePreferences.includes(binding.preference)))
      .map(binding => binding.id),
  );
  const rows = resolveKeyboardBindings(keybindings, platform).filter(row => !excludedIds.has(row.id));
  return (
    <section className="settings-shortcuts" aria-labelledby={id}>
      <h3 id={id} className="settings-subheading">Other shortcuts</h3>
      {KEYBOARD_SCOPES.map(scope => {
        if (scope === 'System') return null;
        const group = rows.filter(row => row.scope === scope);
        return group.length ? (
          <div key={scope} className="settings-shortcuts-group">
            <h3>{scope}</h3>
            {group.map(row => (
              <div key={row.id} className="settings-shortcuts-row" data-binding-id={row.id}>
                <span className="settings-shortcuts-label">
                  {row.label}
                </span>
                <span className="settings-shortcuts-keys">
                  {row.keys.map((key, index) => <kbd key={`${index}-${key}`}>{key}</kbd>)}
                </span>
              </div>
            ))}
          </div>
        ) : null;
      })}
    </section>
  );
}
