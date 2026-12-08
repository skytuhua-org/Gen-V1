import {describe,it,expect} from 'vitest';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';

// Regression for #3879: rename accessibility copy must use the existing sr-only
// utility; a visually-hidden rule does not exist, so that class leaks into the
// visible toolbar.
const source=readFileSync(fileURLToPath(new URL('../apps/web/src/TerminalBody.tsx',import.meta.url)),'utf8');

describe('terminal rename accessibility copy',()=>{
 it('never uses the undefined visually-hidden class',()=>{
  expect(source).not.toContain('visually-hidden');
 });
 it('hides the rename input label with sr-only while keeping the association',()=>{
  expect(source).toContain('className="sr-only" htmlFor="terminal-name-input"');
 });
 it('hides the rename notice live region with sr-only while keeping it polite',()=>{
  expect(source).toContain('className="sr-only" aria-live="polite"');
 });
 it('keeps the sr-only utility defined in the application stylesheet',()=>{
  const styles=readFileSync(fileURLToPath(new URL('../apps/web/src/styles.css',import.meta.url)),'utf8');
  expect(styles).toMatch(/\.sr-only/);
 });
});
