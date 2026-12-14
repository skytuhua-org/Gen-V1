import { HarnessError } from '../contracts/index.ts';
import type { ProgramError, ToolProgramV1 } from '../contracts/tool-program.ts';

export interface ToolProgramResult {
  programId: string;
  state: ToolProgramV1['state'];
  resultRef: string | null;
  sourceRefs: string[];
  /** Remaining handles stay in the authenticated program call graph. */
  sourceRefsOmitted?: number;
  aggregate?: unknown;
  error: ProgramError | null;
  usage: { nestedCalls: number; elapsedMs: number; visibleBytes: number };
}

/** Measure the complete serialized envelope and bound it to the program's
 * output cap. The count includes its own decimal representation, so reach its
 * fixed point: usage is measured bytes, never an approximation. Failure
 * envelopes also obey the cap; full references and the original error stay
 * inspectable in the authenticated program view. */
export function boundProgramResult<T extends ToolProgramResult>(result: T, maxOutputBytes: number, totalSourceRefs: number): T {
  const measure = () => {
    for (let pass = 0; pass < 8; pass++) {
      const bytes = Buffer.byteLength(JSON.stringify(result));
      if (bytes === result.usage.visibleBytes) return bytes;
      result.usage.visibleBytes = bytes;
    }
    return result.usage.visibleBytes;
  };
  while (measure() > maxOutputBytes && result.sourceRefs.length) {
    result.sourceRefs.pop(); result.sourceRefsOmitted = totalSourceRefs - result.sourceRefs.length;
  }
  while (measure() > maxOutputBytes && result.error?.message.length) {
    result.error = { ...result.error, message: result.error.message.slice(0, -1) };
  }
  measure();
  return result;
}
// Backend errors can contain guest-controlled messages, including private tool
// values. Preserve only known codes and host-authored public descriptions.
const backendErrors: Readonly<Record<string, string>> = Object.freeze({
  PROGRAM_BACKEND_UNAVAILABLE: 'The bounded program executor is unavailable',
  PROGRAM_INVALID_INPUT: 'The bounded executor rejected a program input',
  PROGRAM_MEMORY_LIMIT: 'The program exceeded its memory budget',
  PROGRAM_CALL_LIMIT: 'The program exceeded its nested call budget',
  PROGRAM_OUTPUT_LIMIT: 'The explicit aggregate exceeded its byte budget',
  PROGRAM_PROTOCOL_ERROR: 'The bounded executor rejected an invalid protocol message',
  PROGRAM_DELIVERY_COMMIT_FAILED: 'A tool delivery could not be committed',
  PROGRAM_SCRIPT_ERROR: 'Program execution failed; inspect its retained source handles',
  PROGRAM_DEADLINE_EXCEEDED: 'The original program deadline expired',
  PROGRAM_CANCELLED: 'Program execution was cancelled',
});
export const safeError = (error: unknown, originalResultRef: string | null = null): ProgramError => {
  if (!(error instanceof HarnessError)) {
    const backendCode = error && typeof error === 'object' ? Object.getOwnPropertyDescriptor(error, 'code')?.value : undefined;
    if (typeof backendCode === 'string' && Object.hasOwn(backendErrors, backendCode)) {
      return { code: backendCode === 'PROGRAM_DEADLINE_EXCEEDED' ? 'PROGRAM_DEADLINE' : backendCode,
        message: backendErrors[backendCode]!, originalResultRef };
    }
  }
  const code = error instanceof HarnessError ? error.code : 'PROGRAM_FAILED';
  const message = code === 'NESTED_TOOL_FAILED' ? 'The program includes failed source tools; inspect retained source handles'
    : error instanceof HarnessError && /^(REPLAY_|PROGRAM_|CALL_|OUTPUT_|NESTED_|UNSUPPORTED_|TOOL_|INPUT_|KERNEL_)/.test(code)
    ? error.message.slice(0, 1800) : 'Program failed; inspect its retained result reference';
  return { code, message, originalResultRef };
};
