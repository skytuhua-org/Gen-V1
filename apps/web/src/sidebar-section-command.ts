import type { CommandReceipt } from '../../../packages/contracts';

/** Runs a sidebar section command and returns the command result, not its receipt envelope. */
export async function sidebarSectionCommandResult(
  command: (type: string, payload: Record<string, unknown>) => Promise<CommandReceipt>,
  refresh: () => unknown | Promise<unknown>,
  type: string,
  payload: Record<string, unknown>,
): Promise<unknown> {
  const receipt = await command(type, payload);
  await refresh();
  return receipt.result;
}
