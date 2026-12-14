# Operating Braino

PostgreSQL is Braino's source of truth. Qdrant is a rebuildable search projection,
CodeLinker is a stateless parser, and the plugin host is a stateless Wasmtime
sandbox. The supported Compose deployment keeps
PostgreSQL, Qdrant, and the Ollama model cache in named volumes and
provides one command for validation, backup, restore, and upgrades. The Ollama
volume is a rebuildable cache: the normal Compose boot pulls the configured
models again when necessary.

## Preflight

Copy `.env.example` to `.env`, generate independent secrets, then validate the
resolved Compose configuration:

```sh
./braino doctor
```

## Backup

```sh
./braino backup
# Or choose the archive path:
./braino backup /secure/backups/braino-2026-11-08.tar.gz
```

The archive contains a custom-format PostgreSQL dump, an image/version
manifest, and `.env` when it exists. It is created with mode `0600` because the
configuration contains credentials. Store the archive encrypted and off-host.
Qdrant is deliberately not backed up: PostgreSQL can rebuild it.

## Restore

Restore into the checkout for the release you want to run:

```sh
./braino restore /secure/backups/braino-2026-11-08.tar.gz
```

Restore stops the application and its stateless services, replaces the PostgreSQL contents, clears the
rebuildable Qdrant projection, and starts the stack only after the database
restore succeeds. If the archive's `.env` differs from the local file, restore
refuses to continue. Review both files, then use `--force` to replace the local
configuration; the previous file is retained as `.env.before-restore.<time>`.

## Upgrade

Set `BRAINO_IMAGE`, `BRAINO_CODELINKER_IMAGE`, and `BRAINO_PLUGIN_HOST_IMAGE` in `.env` to the exact,
matching release you intend to run, then:

```sh
./braino upgrade
```

Upgrade validates the configuration, creates a pre-upgrade backup, pulls the
configured images, stops the old application, applies each pending database
migration exactly once, and only then starts the new application. A failed
migration rolls back and leaves the application stopped rather than serving
code against the wrong database shape.

## Move one workspace to an instance of its own

Backup and restore carry a whole instance. To take one workspace out of a
database that holds several and into a new instance, use the workspace move
in `packages/db`:

```sh
# Read-only: what would move, table by table, and anything that blocks it.
BRAINO_MOVE_SOURCE_DATABASE_URL=... pnpm --filter @braino/db move:workspace check --workspace <handle>

# Read-only: write the workspace to a directory.
BRAINO_MOVE_SOURCE_DATABASE_URL=... pnpm --filter @braino/db move:workspace export \
  --workspace <handle> --passwords keep --credentials leave --out /secure/moves/<handle>

# Load it into the new instance's database, then compare every table.
BRAINO_MOVE_TARGET_DATABASE_URL=... pnpm --filter @braino/db move:workspace import --in /secure/moves/<handle>
BRAINO_MOVE_TARGET_DATABASE_URL=... pnpm --filter @braino/db move:workspace verify --in /secure/moves/<handle>
```

The source is read in one snapshot and never written. The target must be an
instance on the release the source runs, started once so its schema exists,
with no workspace yet (do not run first-time setup). Stop its application and
scheduler while it loads, start them after, and upgrade only once `verify`
says every table holds what was exported. The load is one transaction: all of
it lands, with every reference and count checked, or none does. The search
index is rebuilt from the loaded rows; nothing is embedded again unless the
new instance uses another embedding model.

What moves: the workspace, its members, its collections, their records,
relationships, history, policies, search text and vectors, what its
connections copied in, its chats, its newspaper, and its usage. What does
not, and why, is in `packages/db/src/workspace-move.ts`, which names every
table. In short:

- **Connections**, with `--credentials leave`, arrive switched off, without
  their credentials: connect each one again from the new instance. With
  `--credentials carry` they arrive as they were. The export then needs both
  instances' `DOCO_ENCRYPTION_KEY`, as `BRAINO_MOVE_SOURCE_ENCRYPTION_KEY` and
  `BRAINO_MOVE_TARGET_ENCRYPTION_KEY` (the value, or the path of a file that
  holds it): it opens each credential with the source's key and seals it again
  with the target's, in memory. Neither key is written anywhere and the
  source's is never given to the new instance, since it also signs every
  session at the source. `check` tries the source's key when it is set, and
  `verify` tries the target's on what was carried. A provider's webhook still
  delivers to the old address until it is moved: for a GitHub connection made
  with a token, set its webhook up again from the new instance, which updates
  the webhook GitHub already holds instead of adding a second one.
  Switch the workspace's connections off at the source once the new instance
  runs, so two instances do not sync the same account.
- **Agents** connect again: their credentials were issued for the old address.
- **People** sign in with email and password. `--passwords keep` carries each
  member's password; `--passwords drop` makes everyone set a new one from an
  emailed link. Passkeys and authenticator apps do not move.
- **Anyone who is not a member** but whom history names goes as a name only.

The exported directory holds the workspace's content, its members' password
hashes when they are kept, and its connections' credentials when they are
carried, sealed so that only the new instance opens them. Keep it off shared
disks and delete it once the move is verified.

Each release, cut when a version bump merges to main and tagged `v<version>`,
publishes signed, SBOM-attested Linux AMD64 and ARM64 images at
`ghcr.io/brainoinc/braino`, `ghcr.io/brainoinc/braino-codelinker`, and
`ghcr.io/brainoinc/braino-plugin-host`.
