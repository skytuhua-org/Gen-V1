import { afterEach, describe, expect, it } from 'vitest';
import { windowsSystemTool } from '../packages/capabilities/windows-system-tools.ts';

const originalSystemRoot = process.env.SystemRoot;
const originalPath = process.env.PATH;
afterEach(() => {
  if (originalSystemRoot === undefined) delete process.env.SystemRoot; else process.env.SystemRoot = originalSystemRoot;
  if (originalPath === undefined) delete process.env.PATH; else process.env.PATH = originalPath;
});

describe('windowsSystemTool', () => {
  it('resolves host authority tools below the configured SystemRoot rather than PATH', () => {
    process.env.SystemRoot = String.raw`D:\WindowsHost`;
    process.env.PATH = String.raw`C:\evil`;
    expect(windowsSystemTool('taskkill.exe')).toBe(String.raw`D:\WindowsHost\System32\taskkill.exe`);
    expect(windowsSystemTool('reg.exe')).toBe(String.raw`D:\WindowsHost\System32\reg.exe`);
  });

  it('uses the standard Windows root when SystemRoot is absent', () => {
    delete process.env.SystemRoot;
    expect(windowsSystemTool('WindowsPowerShell', 'v1.0', 'powershell.exe')).toBe(String.raw`C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe`);
  });
});
