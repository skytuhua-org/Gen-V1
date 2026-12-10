// Version pins are guarded by tests/dependency-notices.test.ts against the exact direct
// dependency pins in package.json; update both together.
// A distribution must retain the packages' complete license and notice files.
export const DEPENDENCY_NOTICES = [
  ['@earendil-works/pi-coding-agent', '1.8.0', 'MIT'],
  ['@anthropic-ai/claude-agent-sdk', '0.3.337', 'SEE LICENSE IN README.md'],
  ['@cursor/sdk', '1.0.38', 'SEE LICENSE IN LICENSE.md; Cursor Terms of Service'],
  // Native metadata declares LICENSE.md but its published archive omits that file; retain the SDK license and complete stock native payload.
  ['@cursor/sdk-win32-x64', '1.0.38', 'SEE LICENSE IN LICENSE.md (published package license declaration)'],
  ['@google/gemini-cli', '0.72.0', 'Apache-2.0'], ['@modelcontextprotocol/sdk', '1.32.2', 'MIT'],
  ['@fontsource-variable/inter', '5.3.1', 'OFL-1.1'],
  ['@fontsource/caveat', '5.3.1', 'OFL-1.1'], ['@fontsource/dancing-script', '5.3.1', 'OFL-1.1'],
  ['@json-render/core', '0.23.2', 'Apache-2.0'], ['@json-render/react', '0.23.2', 'Apache-2.0'],
  ['@remote-dom/polyfill', '1.7.0', 'MIT'], ['@sinclair/typebox', '0.34.52', 'MIT'],
  ['ajv', '8.20.0', 'MIT'], ['katex', '0.19.1', 'MIT; fonts and stretchy SVGs include OFL-1.1 reserved-name notices retained in THIRD_PARTY_NOTICES.md'], ['fastify', '5.12.8', 'MIT'], ['lucide-react', '1.88.0', 'ISC'],
  ['pdf-lib', '1.17.1', 'MIT'], ['pdfjs-dist', '6.5.438', 'Apache-2.0'],
  ['react', '19.3.1', 'MIT'], ['react-dom', '19.3.1', 'MIT'], ['zod', '4.6.7', 'MIT'],
] as const;
