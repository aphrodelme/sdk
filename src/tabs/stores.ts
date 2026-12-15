import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { Address, Hex } from "viem";

// ---------------------------------------------------------------- agent side

export interface AgentTabRecord {
  tabId: Hex;
  provider: Address;
  bondId: string;
  max: string;
  dueAt: number;
  nonce: string;
  /** The highest cumulative this agent ever signed on the tab: it never signs lower. */
  highest: string;
  paid: string;
  /** Upto mode: what the provider last reported as billed, never taken above `highest`. */
  consumed?: string;
  state: "pending" | "open" | "closed";
}

export interface AgentStore {
  list(): Promise<AgentTabRecord[]>;
  get(tabId: Hex): Promise<AgentTabRecord | undefined>;
  /** Must be durable when it resolves: the receipt is sent only after this. */
  put(r: AgentTabRecord): Promise<void>;
}

export class MemoryAgentStore implements AgentStore {
  private m = new Map<string, AgentTabRecord>();
  async list() {
    return [...this.m.values()].map((r) => ({ ...r }));
  }
  async get(tabId: Hex) {
    const r = this.m.get(tabId.toLowerCase());
    return r ? { ...r } : undefined;
  }
  async put(r: AgentTabRecord) {
    this.m.set(r.tabId.toLowerCase(), { ...r });
  }
}

/** One JSON file, replaced atomically (write, fsync, rename) on every put. */
export class FileAgentStore implements AgentStore {
  private m: Map<string, AgentTabRecord>;
  constructor(private path: string) {
    mkdirSync(dirname(path), { recursive: true });
    this.m = new Map(existsSync(path) ? Object.entries(JSON.parse(readFileSync(path, "utf8")) as Record<string, AgentTabRecord>) : []);
  }
  async list() {
    return [...this.m.values()].map((r) => ({ ...r }));
  }
  async get(tabId: Hex) {
    const r = this.m.get(tabId.toLowerCase());
    return r ? { ...r } : undefined;
  }
  async put(r: AgentTabRecord) {
    this.m.set(r.tabId.toLowerCase(), { ...r });
    const tmp = `${this.path}.tmp`;
    const fd = openSync(tmp, "w");
    writeSync(fd, JSON.stringify(Object.fromEntries(this.m)));
    fsyncSync(fd);
    closeSync(fd);
    renameSync(tmp, this.path);
  }
}

// ---------------------------------------------------------------- provider side

export interface ProviderTabRecord {
  tabId: Hex;
  bondId: string;
  signer: Address;
  max: string;
  dueAt: number;
  /** Latest receipt: what the provider can claim. */
  cumulative: string;
  receiptSig: Hex;
  /** What the provider billed (equal to cumulative in exact mode). */
  consumed: string;
  paid: string;
  status: "pending" | "open" | "closed";
}

export interface ProviderStore {
  get(tabId: Hex): Promise<ProviderTabRecord | undefined>;
  /** Must be durable when it resolves: the response is produced only after this. */
  put(r: ProviderTabRecord): Promise<void>;
  delete(tabId: Hex): Promise<void>;
  listOpen(): Promise<ProviderTabRecord[]>;
}

export class MemoryProviderStore implements ProviderStore {
  private m = new Map<string, ProviderTabRecord>();
  async get(tabId: Hex) {
    const r = this.m.get(tabId.toLowerCase());
    return r ? { ...r } : undefined;
  }
  async put(r: ProviderTabRecord) {
    this.m.set(r.tabId.toLowerCase(), { ...r });
  }
  async delete(tabId: Hex) {
    this.m.delete(tabId.toLowerCase());
  }
  async listOpen() {
    return [...this.m.values()].filter((r) => r.status === "open").map((r) => ({ ...r }));
  }
}

const COLS = ["tab_id", "bond_id", "signer", "max", "due_at", "cumulative", "receipt_sig", "consumed", "paid", "status"] as const;
type Row = Record<(typeof COLS)[number], string | number>;
const toRow = (r: ProviderTabRecord): Row => ({
  tab_id: r.tabId.toLowerCase(),
  bond_id: r.bondId,
  signer: r.signer,
  max: r.max,
  due_at: r.dueAt,
  cumulative: r.cumulative,
  receipt_sig: r.receiptSig,
  consumed: r.consumed,
  paid: r.paid,
  status: r.status,
});
const fromRow = (x: Row): ProviderTabRecord => ({
  tabId: x.tab_id as Hex,
  bondId: String(x.bond_id),
  signer: x.signer as Address,
  max: String(x.max),
  dueAt: Number(x.due_at),
  cumulative: String(x.cumulative),
  receiptSig: x.receipt_sig as Hex,
  consumed: String(x.consumed),
  paid: String(x.paid),
  status: x.status as ProviderTabRecord["status"],
});

const UPDATE_SET = COLS.filter((c) => c !== "tab_id")
  .map((c) => c + " = excluded." + c)
  .join(", ");

// node:sqlite is loaded when a SQLite store is made, so importing this module works on a Node without it.
const nodeRequire = createRequire(import.meta.url);

/** SQLite file through node:sqlite, WAL with synchronous=FULL, so a put is on disk when it returns. */
export class SqliteProviderStore implements ProviderStore {
  private db: DatabaseSync;
  constructor(path: string) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    const { DatabaseSync: Db } = nodeRequire("node:sqlite") as typeof import("node:sqlite");
    this.db = new Db(path);
    this.db.exec(
      "pragma journal_mode = wal; pragma synchronous = full; " +
        "create table if not exists tabs (tab_id text primary key, bond_id text not null, signer text not null, max text not null, " +
        "due_at integer not null, cumulative text not null, receipt_sig text not null, consumed text not null, paid text not null, " +
        "status text not null)",
    );
  }
  async get(tabId: Hex) {
    const r = this.db.prepare("select * from tabs where tab_id = ?").get(tabId.toLowerCase()) as Row | undefined;
    return r ? fromRow(r) : undefined;
  }
  async put(r: ProviderTabRecord) {
    const row = toRow(r);
    const marks = COLS.map(() => "?").join(",");
    this.db
      .prepare("insert into tabs (" + COLS.join(",") + ") values (" + marks + ") on conflict(tab_id) do update set " + UPDATE_SET)
      .run(...COLS.map((c) => row[c]));
  }
  async delete(tabId: Hex) {
    this.db.prepare("delete from tabs where tab_id = ?").run(tabId.toLowerCase());
  }
  async listOpen() {
    return (this.db.prepare("select * from tabs where status = 'open'").all() as Row[]).map(fromRow);
  }
  close() {
    this.db.close();
  }
}

/** Minimal shape of a postgres.js client, so the SDK carries no database dependency. */
export interface PgLike {
  unsafe(query: string, params?: never[]): Promise<Row[]>;
}

/** Postgres table `aphrodel_provider_tabs`; each put is one committed statement. */
export class PostgresProviderStore implements ProviderStore {
  private ready: Promise<unknown>;
  constructor(private sql: PgLike) {
    this.ready = sql.unsafe(
      "create table if not exists aphrodel_provider_tabs (tab_id text primary key, bond_id text not null, signer text not null, " +
        "max text not null, due_at bigint not null, cumulative text not null, receipt_sig text not null, consumed text not null, " +
        "paid text not null, status text not null)",
    );
  }
  async get(tabId: Hex) {
    await this.ready;
    const [r] = await this.sql.unsafe("select * from aphrodel_provider_tabs where tab_id = $1", [tabId.toLowerCase()] as never[]);
    return r ? fromRow(r) : undefined;
  }
  async put(r: ProviderTabRecord) {
    await this.ready;
    const row = toRow(r);
    const marks = COLS.map((_, i) => "$" + (i + 1)).join(",");
    await this.sql.unsafe(
      "insert into aphrodel_provider_tabs (" + COLS.join(",") + ") values (" + marks + ") on conflict (tab_id) do update set " + UPDATE_SET,
      COLS.map((c) => row[c]) as never[],
    );
  }
  async delete(tabId: Hex) {
    await this.ready;
    await this.sql.unsafe("delete from aphrodel_provider_tabs where tab_id = $1", [tabId.toLowerCase()] as never[]);
  }
  async listOpen() {
    await this.ready;
    return (await this.sql.unsafe("select * from aphrodel_provider_tabs where status = 'open'")).map(fromRow);
  }
}

/** `memory`, `sqlite:<path>` (the provider default), or a store instance. */
export function providerStoreFrom(spec: string | ProviderStore): ProviderStore {
  if (typeof spec !== "string") return spec;
  if (spec === "memory") return new MemoryProviderStore();
  if (spec.startsWith("sqlite:")) return new SqliteProviderStore(spec.slice("sqlite:".length));
  throw new Error('Unknown store "' + spec + '": use memory, sqlite:<path>, or a ProviderStore.');
}
