import { expect } from 'vitest';
import { HarnessError } from '../../packages/contracts/index.ts';

export const codeOf = (fn: () => unknown): string | null => {
  try { fn(); return null; } catch (error) { return error instanceof HarnessError ? error.code : 'UNEXPECTED'; }
};

export const throwsHarness = (work: () => unknown): HarnessError => {
  try { work(); } catch (e) { expect(e).toBeInstanceOf(HarnessError); return e as HarnessError; }
  return expect.unreachable('expected a HarnessError') as never;
};

export const rejectsHarness = async (work: Promise<unknown>): Promise<HarnessError> => {
  try { await work; } catch (e) { expect(e).toBeInstanceOf(HarnessError); return e as HarnessError; }
  return expect.unreachable('expected a HarnessError') as never;
};
