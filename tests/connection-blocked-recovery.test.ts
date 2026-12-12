import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { AccountReadiness } from '../apps/web/src/Connections';
import type { AccountLoginFlow } from '../packages/contracts/authentication';

// #3702 regression: a re-published blocked sign-in hold instructs the user to
// check connection status and then cancel the sign-in. Both actions must stay
// reachable in the Connections UI while the flow is blocked.
const blockedFlow: AccountLoginFlow = {
  id: 'flow-blocked', providerId: 'openai', accountId: null, state: 'blocked', recovered: true,
  startedAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
  message: 'Native shutdown was not confirmed before the last shutdown. Check connection status, then cancel this sign-in to recover.',
};
// A blocked flow owned by this same process cannot be cancelled at all: the
// native teardown is unconfirmable until restart, so offering the action
// would present an impossible control.
const sameProcessBlockedFlow: AccountLoginFlow = {
  ...blockedFlow, id: 'flow-blocked-same-process', recovered: undefined,
};
const desktop = { bridge: { cancelSignIn: async () => {} }, cancelSignIn: async () => {}, flows: {} } as never;
const render = (flow?: AccountLoginFlow) => renderToStaticMarkup(createElement(AccountReadiness, {
  target: { providerId: 'openai', accountId: null }, flow, desktop, login: () => {}, label: 'OpenAI', busy: false, onAuthChanged: async () => {},
}));

const buttonFor = (markup: string, label: string): string | undefined => {
  const at = markup.indexOf('>' + label + '</button>');
  if (at < 0) return undefined;
  return markup.slice(markup.lastIndexOf('<button', at), at + 1);
};

describe('blocked sign-in recovery actions', () => {
  it('keeps Check connection enabled and exposes Cancel sign-in for a blocked flow', () => {
    const markup = render(blockedFlow);
    const check = buttonFor(markup, 'Check connection');
    expect(check).toBeDefined();
    expect(check).not.toContain('disabled');
    const cancel = buttonFor(markup, 'Cancel sign-in');
    expect(cancel).toBeDefined();
    expect(cancel).not.toContain('disabled');
  });
  it('does not offer Cancel sign-in when no flow is active or blocked', () => {
    const markup = render(undefined);
    expect(buttonFor(markup, 'Cancel sign-in')).toBeUndefined();
  });
  it('does not offer the impossible Cancel sign-in for a same-process blocked flow', () => {
    const markup = render(sameProcessBlockedFlow);
    expect(buttonFor(markup, 'Cancel sign-in')).toBeUndefined();
    const check = buttonFor(markup, 'Check connection');
    expect(check).toBeDefined();
  });
  it('still renders the recovery instruction to the user', () => {
    expect(render(blockedFlow)).toContain('cancel this sign-in to recover');
  });
});
