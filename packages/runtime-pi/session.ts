import { sha256Hex } from "../core/hash.ts";
import { mkdir, open, realpath, stat } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { HarnessError, type StartRun } from "../contracts/index.ts";
import { loadSdk } from "./sdk.ts";
import type { ModelPurpose } from "../runtime/model-only.ts";
import { z } from "zod";

export function taskPaths(dataDir: string, threadId: string) {
  const agentDir = resolve(dataDir, "pi");
  const taskDir = join(agentDir, "tasks", sha256Hex(threadId));
  return { agentDir, taskDir, sessionsDir: join(taskDir, "sessions"), authPath: join(agentDir, "auth.json") };
}

function within(root: string, path: string) {
  const part = relative(root, path);
  return part !== "" && !part.startsWith("..") && !isAbsolute(part);
}

const SESSION_HEADER_BYTES = 64 * 1024;
const invalidHeader = () => new HarnessError("PI_SESSION_INVALID", "The selected Pi session has an invalid session header.");
const sessionHeaderSchema = z.looseObject({ type: z.literal("session"), id: z.string().min(1).max(500), version: z.number().int().positive() });

// Resume only needs the first JSONL record. Transcript size must not determine
// the memory cost of this validation.
async function readSessionHeader(path: string): Promise<string> {
  const file = await open(path, "r");
  try {
    const header = Buffer.alloc(SESSION_HEADER_BYTES + 1);
    const decode = (end: number) => {
      try { return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(header.subarray(0, end)); }
      catch { throw invalidHeader(); }
    };
    let length = 0;
    while (length < header.length) {
      const {bytesRead} = await file.read(header, length, Math.min(4096, header.length - length), length);
      if (!bytesRead) return decode(length);
      const newline = header.subarray(length, length + bytesRead).indexOf(10);
      if (newline !== -1) return decode(length + newline);
      length += bytesRead;
    }
    throw invalidHeader();
  } finally { await file.close(); }
}

export async function validateSessionPath(dataDir: string, sessionPath: string, threadId?: string): Promise<string> {
  const expected = threadId === undefined ? resolve(dataDir, "pi", "tasks") : taskPaths(dataDir, threadId).sessionsDir;
  const path = resolve(sessionPath);
  if (!within(expected, path) || !path.endsWith(".jsonl")) throw new HarnessError("PI_SESSION_MISMATCH", "Pi session does not belong to this task.");
  const absent = (error: unknown): never => {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new HarnessError("PI_SESSION_MISSING", "Pi session history is missing or moved. Restore the session file or start a new session.");
    throw error;
  };
  const [realRoot, realFile] = await Promise.all([realpath(expected), realpath(path)]).catch(absent);
  const info = await stat(realFile).catch(absent);
  if (!within(realRoot, realFile) || !info.isFile()) throw new HarnessError("PI_SESSION_MISMATCH", "Pi session is outside task storage.");
  const first = await readSessionHeader(realFile);
  try {
    if (!sessionHeaderSchema.safeParse(JSON.parse(first)).success) throw new Error();
  } catch { throw invalidHeader(); }
  return realFile;
}


function transportScoped(input: Pick<StartRun, "transportSessionId">) {
  return typeof input.transportSessionId === 'string' && input.transportSessionId.length > 0;
}

export function piTaskPathIdentity(input: Pick<StartRun, "threadId" | "transportSessionId">, _purpose?: ModelPurpose) {
  return transportScoped(input) ? input.transportSessionId! : input.threadId;
}

export async function openTaskSession(dataDir: string, input: Pick<StartRun, "threadId" | "sessionPath" | "transportSessionId">, purpose?: ModelPurpose) {
  const sdk = await loadSdk();
  const ephemeral = purpose === 'memory-extraction' || purpose === 'composer-enhance' || purpose === 'prediction' || purpose === 'context-auxiliary';
  const paths = taskPaths(dataDir, piTaskPathIdentity(input, purpose));
  if (ephemeral) {
    const code = purpose === 'memory-extraction' ? 'MEMORY_EXTRACTION_SESSION_UNSUPPORTED' : purpose === 'prediction' ? 'PREDICTION_SESSION_UNSUPPORTED' : purpose === 'context-auxiliary' ? 'CONTEXT_AUXILIARY_SESSION_UNSUPPORTED' : 'ENHANCE_SESSION_UNSUPPORTED';
    if (input.sessionPath !== null) throw new HarnessError(code, 'This isolated purpose cannot resume or persist a native conversation.');
    return sdk.SessionManager.inMemory(paths.taskDir, input.transportSessionId ? { id: input.transportSessionId } : undefined);
  }
  await mkdir(paths.sessionsDir, { recursive: true, mode: 0o700 });
  if (input.sessionPath) {
    const path = await validateSessionPath(dataDir, input.sessionPath, piTaskPathIdentity(input, purpose));
    return sdk.SessionManager.open(path, dirname(path), paths.taskDir);
  }
  return sdk.SessionManager.create(paths.taskDir, paths.sessionsDir, input.transportSessionId ? { id: input.transportSessionId } : undefined);
}
