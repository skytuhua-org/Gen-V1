import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { AccountReadiness } from '../apps/web/src/Connections';
import type { AccountLoginFlow } from '../packages/contracts/authentication';

const failedFlow: AccountLoginFlow = {
  id: 'flow-failed', providerId: 'openai', accountId: null, state: 'failed',
  startedAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
  message: 'The sign-in window did not close. Close it yourself, then try again.',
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

describe('sign-in actions', () => {
  it('shows the failure and retry action after unconfirmed shutdown', () => {
    const markup = render(failedFlow);
    expect(markup).toContain(failedFlow.message);
    expect(markup).toContain('Retry sign-in');
    expect(buttonFor(markup, 'Check connection')).toBeDefined();
    expect(buttonFor(markup, 'Cancel sign-in')).toBeUndefined();
  });
  it('offers cancellation only for active sign-in', () => {
    expect(buttonFor(render(), 'Cancel sign-in')).toBeUndefined();
    const cancel = buttonFor(render({...failedFlow, state:'waiting'}), 'Cancel sign-in');
    expect(cancel).toBeDefined();
    expect(cancel).not.toContain('disabled');
    expect(buttonFor(render({...failedFlow, state:'cancelling'}), 'Cancel sign-in')).toContain('disabled');
  });
});
