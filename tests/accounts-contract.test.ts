import {describe, expect, it} from 'vitest';
import {isAccountId} from '../packages/contracts/accounts.ts';

describe('isAccountId', () => {
  it('accepts UUIDv4 account ids in either case', () => {
    for (const id of [
      '123e4567-e89b-42d3-a456-426614174000',
      '123E4567-E89B-42D3-A456-426614174000',
      '00000000-0000-4000-8000-000000000000',
      'ffffffff-ffff-4fff-bfff-ffffffffffff',
    ]) {
      expect(isAccountId(id), id).toBe(true);
    }
  });

  it('rejects other UUID versions and variants', () => {
    for (const id of [
      '123e4567-e89b-12d3-a456-426614174000',
      '123e4567-e89b-52d3-a456-426614174000',
      '123e4567-e89b-42d3-0456-426614174000',
      '123e4567-e89b-42d3-c456-426614174000',
    ]) {
      expect(isAccountId(id), id).toBe(false);
    }
  });

  it('rejects malformed strings and non-string values', () => {
    for (const value of [
      '',
      '123e4567-e89b-42d3-a456-42661417400',
      '123e4567-e89b-42d3-a456-4266141740000',
      '123e4567-e89b-42d3-a456-42661417400g',
      ' 123e4567-e89b-42d3-a456-426614174000',
      '123e4567-e89b-42d3-a456-426614174000 ',
      '123e4567e89b42d3a456426614174000',
      null,
      undefined,
      42,
      {},
      [],
    ]) {
      expect(isAccountId(value), String(value)).toBe(false);
    }
  });
});
