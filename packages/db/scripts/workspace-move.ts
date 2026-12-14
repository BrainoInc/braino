import { once } from "node:events";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { type Gzip, createGunzip, createGzip } from "node:zlib";
import pg from "pg";
import { databasePoolConfig } from "../src/client.js";
import {
  type WorkspaceMoveManifest,
  type WorkspaceMoveSink,
  type WorkspaceMoveSource,
  exportWorkspace,
  importWorkspace,
  verifyWorkspaceMove,
} from "../src/workspace-move.js";

function usage(): never {
  throw new Error(`Usage:
  pnpm move:workspace check  --workspace <handle-or-id>
  pnpm move:workspace export --workspace <handle-or-id> --passwords keep|drop --out <directory>
  pnpm move:workspace import --in <directory>
  pnpm move:workspace verify --in <directory>

check and export read the source and change nothing there:
  BRAINO_MOVE_SOURCE_DATABASE_URL, and for a database that asks for a client
  certificate BRAINO_MOVE_SOURCE_DATABASE_CA, _CERT and _KEY (each the PEM
  itself or the path of a file that holds it).
import and verify use the target, an instance with the source's schema and no
workspace yet:
  BRAINO_MOVE_TARGET_DATABASE_URL (and _CA, _CERT, _KEY likewise).

The exported directory holds the workspace's content, and its members'
password hashes when asked to keep them. Keep it off shared disks and delete
it once the move is verified.`);
}

function option(args: string[], name: string): string | undefined {
  const index = args.indexOf(name);
  if (index < 0) return undefined;
  const value = args[index + 1];
  if (!value || value.startsWith("--")) throw new Error(`${name} requires a value`);
  return value;
}

async function pemOrFile(value: string | undefined): Promise<string | undefined> {
  const trimmed = value?.trim();
  if (!trimmed) return undefined;
  return trimmed.includes("-----BEGIN") ? trimmed : readFile(resolve(trimmed), "utf8");
}

async function connect(
  side: "SOURCE" | "TARGET",
): Promise<{ pool: pg.Pool; client: pg.PoolClient }> {
  const prefix = `BRAINO_MOVE_${side}_DATABASE`;
  const url = process.env[`${prefix}_URL`]?.trim();
  if (!url) throw new Error(`${prefix}_URL is required`);
  const pool = new pg.Pool({
    ...databasePoolConfig({
      DOCO_DATABASE_URL: url,
      DOCO_DATABASE_CA: await pemOrFile(process.env[`${prefix}_CA`]),
      DOCO_DATABASE_CERT: await pemOrFile(process.env[`${prefix}_CERT`]),
      DOCO_DATABASE_KEY: await pemOrFile(process.env[`${prefix}_KEY`]),
    }),
    max: 1,
  });
  return { pool, client: await pool.connect() };
}

const fileOf = (directory: string, table: string) => join(directory, `${table}.jsonl.gz`);

/** One gzipped file a table, one row a line. */
class DirectorySink implements WorkspaceMoveSink {
  private readonly open = new Map<string, Gzip>();
  private readonly finished: Promise<unknown>[] = [];

  constructor(private readonly directory: string) {}

  async write(table: string, lines: string[]): Promise<void> {
    let stream = this.open.get(table);
    if (!stream) {
      stream = createGzip();
      const file = createWriteStream(fileOf(this.directory, table), { flags: "wx", mode: 0o600 });
      stream.pipe(file);
      this.finished.push(once(file, "finish"));
      this.open.set(table, stream);
    }
    if (!stream.write(`${lines.join("\n")}\n`)) await once(stream, "drain");
  }

  async close(): Promise<void> {
    for (const stream of this.open.values()) stream.end();
    await Promise.all(this.finished);
  }
}

class DirectorySource implements WorkspaceMoveSource {
  constructor(
    private readonly directory: string,
    private readonly manifest: WorkspaceMoveManifest,
  ) {}

  async *read(table: string): AsyncIterable<string[]> {
    if (this.manifest.tables[table]?.rows === 0) return;
    const lines = createInterface({
      input: createReadStream(fileOf(this.directory, table)).pipe(createGunzip()),
      crlfDelay: Number.POSITIVE_INFINITY,
    });
    let batch: string[] = [];
    let bytes = 0;
    for await (const line of lines) {
      batch.push(line);
      bytes += line.length;
      if (batch.length >= 500 || bytes >= 4_000_000) {
        yield batch;
        batch = [];
        bytes = 0;
      }
    }
    if (batch.length > 0) yield batch;
  }
}

async function readManifest(directory: string): Promise<WorkspaceMoveManifest> {
  return JSON.parse(await readFile(join(directory, "manifest.json"), "utf8"));
}

function report(manifest: WorkspaceMoveManifest): void {
  const moved = Object.entries(manifest.tables).filter(([, table]) => table.rows > 0);
  const width = Math.max(...moved.map(([table]) => table.length), 10);
  process.stdout.write(
    `${[
      `Workspace ${manifest.workspace.name} (${manifest.workspace.handle}, ${manifest.workspace.id})`,
      `Source: PostgreSQL ${manifest.postgresVersion}, ${manifest.migrations.length} migrations, last ${manifest.migrations.at(-1)?.name ?? "none"}`,
      `${manifest.counts.collections} collections, ${manifest.counts.members} members, ${manifest.counts.namesOnly} other people as names only`,
      "",
      ...moved.map(([table, { rows }]) => `${table.padEnd(width)}  ${String(rows).padStart(9)}`),
      "",
      `${Object.keys(manifest.tables).length - moved.length} more tables move and are empty; ${Object.keys(manifest.stayed).length} tables stay.`,
      ...manifest.embeddings.map(
        (e) =>
          `Embeddings ${e.model}: ${e.chunks} chunks, ${e.withoutVector} without a vector here (embedded again).`,
      ),
      `History recorded under a changeset that does not move: ${manifest.historyLeftBehind.nodeVersions} record versions, ${manifest.historyLeftBehind.edgeVersions} relationship versions.`,
      ...(manifest.credentialLikeKeys.length > 0
        ? [
            "",
            "JSON keys in moved rows that read like a credential's (look before moving):",
            ...manifest.credentialLikeKeys.map(
              (k) => `  ${k.table}.${k.column}: "${k.key}", ${k.times} times`,
            ),
          ]
        : ["No JSON key in a moved row reads like a credential's."]),
      ...(manifest.dangling.length > 0
        ? [
            "",
            "Rows that name a row that does not move (the export refuses until these are settled):",
            ...manifest.dangling.map(
              (d) => `  ${d.rows} of ${d.table}: ${d.constraint} to ${d.parent}`,
            ),
          ]
        : ["No moved row names a row that stays."]),
    ].join("\n")}\n`,
  );
}

async function checkCommand(args: string[]): Promise<void> {
  const workspace = option(args, "--workspace");
  if (!workspace) usage();
  const { pool, client } = await connect("SOURCE");
  try {
    report(await exportWorkspace(client, workspace, null, { passwords: "keep", checkOnly: true }));
  } finally {
    client.release();
    await pool.end();
  }
}

async function exportCommand(args: string[]): Promise<void> {
  const workspace = option(args, "--workspace");
  const passwords = option(args, "--passwords");
  const out = option(args, "--out");
  if (!workspace || !out || (passwords !== "keep" && passwords !== "drop")) usage();
  const directory = resolve(out);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  if ((await readdir(directory)).length > 0) {
    throw new Error(`${directory} is not empty; export into a new directory.`);
  }
  const { pool, client } = await connect("SOURCE");
  const sink = new DirectorySink(directory);
  try {
    const manifest = await exportWorkspace(client, workspace, sink, {
      passwords,
      onTable: (table, rows) => process.stderr.write(`exported ${table}: ${rows}\n`),
    });
    await sink.close();
    await writeFile(join(directory, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`, {
      flag: "wx",
      mode: 0o600,
    });
    report(manifest);
    process.stdout.write(`\nWritten to ${directory}\n`);
  } finally {
    client.release();
    await pool.end();
  }
}

async function importCommand(args: string[]): Promise<void> {
  const input = option(args, "--in");
  if (!input) usage();
  const directory = resolve(input);
  const manifest = await readManifest(directory);
  const { pool, client } = await connect("TARGET");
  try {
    const result = await importWorkspace(
      client,
      manifest,
      new DirectorySource(directory, manifest),
      {
        onTable: (table, rows) => process.stderr.write(`loaded ${table}: ${rows}\n`),
      },
    );
    const total = Object.values(result.rows).reduce((sum, rows) => sum + rows, 0);
    process.stdout.write(
      `Loaded ${result.workspace.name}: ${total} rows in ${Object.keys(result.rows).length} tables, every reference and count checked; ${result.queuedVectors} vectors queued for the search index.\n`,
    );
  } finally {
    client.release();
    await pool.end();
  }
}

async function verifyCommand(args: string[]): Promise<void> {
  const input = option(args, "--in");
  if (!input) usage();
  const manifest = await readManifest(resolve(input));
  const { pool, client } = await connect("TARGET");
  try {
    const comparison = await verifyWorkspaceMove(client, manifest);
    const width = Math.max(...comparison.map((row) => row.table.length), 10);
    const different = comparison.filter((row) => !row.same && !row.shared);
    process.stdout.write(
      `${[
        `${"table".padEnd(width)}   exported       held  same`,
        ...comparison
          .filter((row) => row.exported > 0 || row.held > 0)
          .map(
            (row) =>
              `${row.table.padEnd(width)}  ${String(row.exported).padStart(9)}  ${String(row.held).padStart(9)}  ${row.same ? "yes" : row.shared ? "shared" : "NO"}`,
          ),
        "",
        different.length === 0
          ? `All ${comparison.length} tables hold what was exported, value for value.`
          : `${different.length} tables differ: ${different.map((row) => row.table).join(", ")}.`,
      ].join("\n")}\n`,
    );
    if (different.length > 0) process.exitCode = 1;
  } finally {
    client.release();
    await pool.end();
  }
}

const [command, ...args] = process.argv.slice(2);
try {
  if (command === "check") await checkCommand(args);
  else if (command === "export") await exportCommand(args);
  else if (command === "import") await importCommand(args);
  else if (command === "verify") await verifyCommand(args);
  else usage();
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
