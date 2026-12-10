import { spawn, type ChildProcess } from "node:child_process";
import { sep } from "node:path";
import { pathToFileURL } from "node:url";
import { sha256Hex as sha } from "./hash.ts";
import { HarnessError } from "../contracts/index.ts";
import { CODE_INTELLIGENCE_LIMITS, type CodePosition, type RangeEncoding } from "../contracts/code-intelligence.ts";
import type {
  LanguageServerAdapter,
  LanguageServerDescriptor,
  LspDiagnostic,
  LspDocument,
  LspWorkspaceEdit,
  NavigationKind,
} from "./code-intelligence-lsp.ts";

// ---------------------------------------------------------------------------
// Stdio LSP adapter: real JSON-RPC over a spawned server process.
// ---------------------------------------------------------------------------

const LSP_TIMEOUT_MS = 5000;

/** One real language server over stdio, speaking JSON-RPC 2.0 with
 * Content-Length framing. The protocol is explicit: initialize/initialized,
 * didOpen/didChange (full sync) + textDocument/diagnostic pull, the bounded
 * navigation methods, rename, then shutdown+exit. */
export class StdioLspAdapter implements LanguageServerAdapter {
  readonly serverIdentity: string;
  encoding: RangeEncoding = "UTF16";
  private readonly child: ChildProcess;
  private seq = 0;
  private readonly pending = new Map<number, { accept: (v: unknown) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  private buffer = Buffer.alloc(0);
  private ready: Promise<void>;
  private documents = new Map<string, { version: number }>();
  private exited = false;

  constructor(descriptor: LanguageServerDescriptor, private readonly root: string) {
    this.child = spawn(descriptor.executable, descriptor.argv, { cwd: root, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    this.serverIdentity = sha([descriptor.executable, ...descriptor.argv].join("\0")).slice(0, 16);
    this.child.stdout!.on("data", (chunk: Buffer) => this.onData(chunk));
    // Servers commonly log to stderr; an unread pipe fills and blocks the server
    // before it can answer the next request.
    this.child.stderr!.on("data", () => {});
    this.child.once("error", () => this.failAll(new HarnessError("UNAVAILABLE", "The language server could not start.")));
    this.child.once("exit", () => { this.exited = true; this.failAll(new HarnessError("UNAVAILABLE", "The language server exited.")); });
    this.ready = this.initialize();
  }

  private failAll(error: Error) {
    for (const pending of this.pending.values()) { clearTimeout(pending.timer); pending.reject(error); }
    this.pending.clear();
  }

  private onData(chunk: Buffer) {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    for (;;) {
      const header = this.buffer.indexOf("\r\n\r\n");
      if (header < 0) return;
      const match = /Content-Length:\s*(\d+)/i.exec(this.buffer.subarray(0, header).toString("utf8"));
      if (!match) { this.buffer = this.buffer.subarray(header + 4); continue; }
      const length = Number(match[1]);
      if (this.buffer.length < header + 4 + length) return;
      const body = this.buffer.subarray(header + 4, header + 4 + length);
      this.buffer = this.buffer.subarray(header + 4 + length);
      let message: Record<string, unknown>;
      try { message = JSON.parse(body.toString("utf8")); } catch { continue; }
      const id = message.id;
      if (typeof id === "number") {
        const pending = this.pending.get(id);
        if (pending) {
          this.pending.delete(id); clearTimeout(pending.timer);
          if (message.error) pending.reject(new HarnessError("UNAVAILABLE", "The language server request failed.", message.error));
          else pending.accept(message.result);
        }
      }
    }
  }

  private send(method: string, params: unknown, signal: AbortSignal): Promise<unknown> {
    if (this.exited) return Promise.reject(new HarnessError("UNAVAILABLE", "The language server exited."));
    const id = ++this.seq;
    const payload = Buffer.from(JSON.stringify({ jsonrpc: "2.0", id, method, params }), "utf8");
    this.child.stdin!.write(`Content-Length: ${payload.length}\r\n\r\n`);
    this.child.stdin!.write(payload);
    return new Promise((accept, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new HarnessError("UNAVAILABLE", "The language server timed out.")); }, LSP_TIMEOUT_MS);
      this.pending.set(id, { accept, reject, timer });
      const onAbort = () => { this.pending.delete(id); clearTimeout(timer); reject(new HarnessError("CANCELLED", "The request was cancelled.")); };
      if (signal.aborted) onAbort(); else signal.addEventListener("abort", onAbort, { once: true });
    });
  }

  private notify(method: string, params: unknown) {
    if (this.exited) return;
    const payload = Buffer.from(JSON.stringify({ jsonrpc: "2.0", method, params }), "utf8");
    try {
      this.child.stdin!.write(`Content-Length: ${payload.length}\r\n\r\n`);
      this.child.stdin!.write(payload);
    } catch { /* stdin closed mid-teardown */ }
  }

  private async initialize(): Promise<void> {
    const result = await this.send("initialize", {
      processId: null,
      rootUri: pathToFileURL(this.root).href,
      capabilities: {
        textDocument: {
          synchronization: { didOpen: true, didChange: true, didClose: true },
          diagnostic: { dynamicRegistration: false },
          definition: {}, references: {}, implementation: {}, hover: {}, rename: {},
        },
        general: { positionEncodings: ["utf-8", "utf-16", "utf-32"] },
      },
      workspaceFolders: [{ uri: pathToFileURL(this.root).href, name: this.root.split(sep).at(-1) ?? "workspace" }],
    }, new AbortController().signal).catch(error => { throw error; });
    this.notify("initialized", {});
    const negotiated = (result as { capabilities?: { positionEncoding?: string } } | null)?.capabilities?.positionEncoding;
    this.encoding = negotiated === "utf-8" ? "UTF8" : negotiated === "utf-32" ? "UTF32" : "UTF16";
  }

  private async ready_(): Promise<void> { await this.ready; if (this.exited) throw new HarnessError("UNAVAILABLE", "The language server exited."); }

  async openDocument(document: LspDocument, _signal: AbortSignal): Promise<void> {
    await this.ready_();
    if (!this.documents.has(document.uri)) {
      this.documents.set(document.uri, { version: document.version });
      this.notify("textDocument/didOpen", { textDocument: { uri: document.uri, languageId: document.languageId, version: document.version, text: document.text } });
    } else await this.changeDocument(document, _signal);
  }

  async changeDocument(document: LspDocument, _signal: AbortSignal): Promise<void> {
    await this.ready_();
    this.documents.set(document.uri, { version: document.version });
    this.notify("textDocument/didChange", {
      textDocument: { uri: document.uri, version: document.version },
      contentChanges: [{ text: document.text }],
    });
  }

  async closeDocument(path: string, _signal: AbortSignal): Promise<void> {
    const uri = pathToFileURL(path).href;
    this.documents.delete(uri);
    this.notify("textDocument/didClose", { textDocument: { uri } });
  }

  async pullDiagnostics(document: LspDocument, signal: AbortSignal): Promise<LspDiagnostic[]> {
    await this.ready_();
    const result = await this.send("textDocument/diagnostic", { textDocument: { uri: document.uri } }, signal);
    const items = (result as { items?: LspDiagnostic[] } | null)?.items;
    return Array.isArray(items) ? items.slice(0, CODE_INTELLIGENCE_LIMITS.diagnostics) : [];
  }

  async navigate(kind: NavigationKind, document: LspDocument, position: CodePosition, signal: AbortSignal): Promise<unknown> {
    await this.ready_();
    const params = { textDocument: { uri: document.uri }, position };
    const method = kind === "hover" ? "textDocument/hover" : `textDocument/${kind}`;
    return this.send(method, params, signal);
  }

  async rename(document: LspDocument, position: CodePosition, newName: string, signal: AbortSignal): Promise<LspWorkspaceEdit> {
    await this.ready_();
    const result = await this.send("textDocument/rename", { textDocument: { uri: document.uri }, position, newName }, signal);
    return (result ?? {}) as LspWorkspaceEdit;
  }

  async dispose(): Promise<void> {
    try {
      if (!this.exited) {
        await this.send("shutdown", null, new AbortController().signal).catch(() => {});
        this.notify("exit", {});
      }
    } finally {
      if (!this.exited) this.child.kill();
    }
  }
}
