import {afterEach, describe, expect, it, vi} from "vitest";
import {mkdtempSync, rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {DatabaseSync} from "node:sqlite";
import {Store} from "../packages/storage/store.ts";

// Fault-injection fixtures for issue #1955's distinct consistent-read repair:
// multi-statement projections must expose one committed SQLite view even when
// a second connection commits between their first and later SELECTs.
const connections: (() => void)[] = [];
const directories: string[] = [];
afterEach(() => {
  const errors: unknown[] = [];
  for (const close of connections.splice(0).reverse()) {
    try { close(); } catch (error) { errors.push(error); }
  }
  for (const dir of directories.splice(0)) {
    try { rmSync(dir, {recursive: true, force: true}); } catch (error) { errors.push(error); }
  }
  if (errors.length) throw new AggregateError(errors, "fixture cleanup failed");
});
function trackClose(close: () => void) {
  connections.push(() => {
    try { close(); } catch (error) {
      if (error instanceof Error && error.message === "database is not open") return;
      throw error;
    }
  });
}
function setup() {
  const dir = mkdtempSync(join(tmpdir(), "harness-store-read-txn-"));
  directories.push(dir);
  const store = new Store(dir);
  trackClose(() => store.close());
  return {store, path: join(dir, "harness.sqlite")};
}
function secondConnection(path: string): DatabaseSync {
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode=WAL; PRAGMA busy_timeout=50;");
  trackClose(() => db.close());
  return db;
}
const entityInsert = (db: DatabaseSync) =>
  db.prepare("INSERT INTO entities(kind,id,thread_id,body) VALUES(?,?,?,?) ON CONFLICT(kind,id) DO UPDATE SET thread_id=excluded.thread_id,body=excluded.body");

function seedThread(store: Store) {
  store.internal("fixture.seed", null, () => {
    store.put("thread", "t1", null, {id: "t1", title: "T", status: "ready", runId: null});
    store.put("message", "m1", "t1", {id: "m1", threadId: "t1", content: "before"});
  });
}

// The race is pinned to the archivedThread SELECT itself rather than an
// incidental number of prepare calls: inject only after that result has been
// read and before the dependent entity scan is prepared.
function injectAfterArchivedRead(store: Store, write: () => void) {
  const realPrepare = store.db.prepare.bind(store.db);
  let injected = false;
  const spy = vi.spyOn(store.db, "prepare").mockImplementation((sql: string) => {
    const statement = realPrepare(sql);
    if (!injected && sql === "SELECT id,body FROM entities WHERE kind=?") {
      const all = statement.all.bind(statement);
      (statement as {all: typeof statement.all}).all = ((...args: unknown[]) => {
        const rows = all(...args as []);
        injected = true;
        write();
        return rows;
      }) as typeof statement.all;
    }
    return statement;
  });
  return {spy, committed: () => injected};
}

describe("consistent multi-statement store reads", () => {
  it("gives snapshot() the pre-commit view when a second connection commits after the archived read", () => {
    const {store, path} = setup();
    const other = secondConnection(path);
    seedThread(store);
    const race = injectAfterArchivedRead(store, () => {
      other.exec("BEGIN");
      entityInsert(other).run("archivedThread", "t1", null, "true");
      entityInsert(other).run("message", "m2", "t1", JSON.stringify({id: "m2", threadId: "t1", content: "after"}));
      other.exec("COMMIT");
    });

    const snapshot = store.snapshot();
    race.spy.mockRestore();
    expect(race.committed(), "second writer did not commit at the archived-read barrier").toBe(true);
    // Deferred SQLite read transactions pin the pre-commit view: the new
    // archive marker and message are both absent rather than half-visible.
    expect(snapshot.threads.map(thread => thread.id)).toContain("t1");
    expect(snapshot.messages.map(message => message.id)).toEqual(["m1"]);

    const after = store.snapshot();
    expect(after.threads.map(thread => thread.id)).not.toContain("t1");
    expect(after.messages.map(message => message.id)).not.toContain("m2");
  });

  it("gives attentionProjection() one view across archived-thread and operation/request reads", () => {
    const {store, path} = setup();
    const other = secondConnection(path);
    store.internal("fixture.seed", null, () => {
      store.put("thread", "t1", null, {id: "t1", title: "T", status: "ready", runId: null});
      store.put("request", "r1", "t1", {id: "r1", threadId: "t1"});
    });
    const race = injectAfterArchivedRead(store, () => {
      other.exec("BEGIN");
      entityInsert(other).run("archivedThread", "t1", null, "true");
      entityInsert(other).run("request", "r2", "t1", JSON.stringify({id: "r2", threadId: "t1"}));
      other.exec("COMMIT");
    });

    const projection = store.attentionProjection();
    race.spy.mockRestore();
    expect(race.committed(), "second writer did not commit at the archived-read barrier").toBe(true);
    // A torn view would combine still-visible t1 with post-commit r2. The
    // pinned pre-commit view has t1 but only r1.
    expect(projection.threads.map(thread => thread.id)).toContain("t1");
    expect(projection.requests.map(request => request.id)).toEqual(["r1"]);

    const after = store.attentionProjection();
    expect(after.threads.map(thread => thread.id)).not.toContain("t1");
    expect(after.requests.map(request => request.id)).toEqual([]);
  });

  it("keeps snapshot reads inside a caller-owned command transaction", () => {
    const {store} = setup();
    seedThread(store);
    const realExec = store.db.exec.bind(store.db);
    const statements: string[] = [];
    const spy = vi.spyOn(store.db, "exec").mockImplementation((sql: string) => {
      statements.push(sql);
      return realExec(sql);
    });
    store.internal("fixture.nested-read", null, () => {
      const snapshot = store.snapshot();
      expect(snapshot.threads.map(thread => thread.id)).toContain("t1");
      store.put("sample", "nested", null, {v: 1});
    });
    spy.mockRestore();
    expect(statements).toContain("BEGIN IMMEDIATE");
    expect(statements).not.toContain("BEGIN DEFERRED");
    expect(store.get("sample", "nested")).toEqual({v: 1});
  });

  it("marks a failed read rollback for reconciliation, then exposes a fresh external commit", () => {
    const {store, path} = setup();
    const other = secondConnection(path);
    seedThread(store);
    const realExec = store.db.exec.bind(store.db);
    let failReadClose = true;
    const spy = vi.spyOn(store.db, "exec").mockImplementation((sql: string) => {
      if (failReadClose && sql === "COMMIT") throw new Error("injected read commit failure");
      if (failReadClose && sql === "ROLLBACK") throw new Error("injected read rollback failure");
      return realExec(sql);
    });

    expect(() => store.snapshot()).toThrowError("injected read commit failure");
    expect(() => store.db.isTransaction).toThrowError(expect.objectContaining({name: "HarnessError", code: "STORE_INCONSISTENT"}));

    failReadClose = false;
    other.exec("BEGIN");
    entityInsert(other).run("thread", "t2", null, JSON.stringify({id: "t2", title: "T2", status: "ready", runId: null}));
    other.exec("COMMIT");
    const recovered = store.snapshot();
    spy.mockRestore();
    expect(recovered.threads.map(thread => thread.id)).toContain("t2");
    expect(store.db.isTransaction).toBe(false);
  });
});
