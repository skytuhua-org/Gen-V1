import {describe, expect, it} from 'vitest';
import {integrationPlainError, inventoryPlainError} from '../apps/web/src/integration-errors.ts';

describe('integration plain-language error mapping (#1301 UI-003)',()=>{
 it('maps ENOENT to missing-files guidance with the integration name',()=>{
  const out=integrationPlainError("ENOENT: no such file or directory, lstat 'C:/x/y'","Graphify");
  expect(out).toContain('Graphify');
  expect(out).toContain('missing');
  expect(out).not.toContain('ENOENT');
 });
 it('maps permission errors to permission guidance',()=>{
  const out=integrationPlainError('EACCES: permission denied, open x','Biome');
  expect(out).toContain('permission');
  expect(out).not.toContain('EACCES');
 });
 it('falls back to generic guidance for unrecognized errors',()=>{
  const out=integrationPlainError('TypeError: undefined is not a function','Emil');
  expect(out).toContain('Emil');
  expect(out).toContain('technical details');
 });
 it('maps inventory ENOENT to harness repair guidance',()=>{
  const out=inventoryPlainError('ENOENT: no such file or directory');
  expect(out).toContain('inventory');
  expect(out).not.toContain('ENOENT');
 });
 it('maps inventory generic failures without leaking raw text',()=>{
  const out=inventoryPlainError('socket hangup');
  expect(out).toContain('could not be loaded');
  expect(out).not.toContain('socket hangup');
 });
});
