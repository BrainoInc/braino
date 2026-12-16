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

## Sign-in and second factors

Everyone signs in with their email and password, then a second factor on a page
of its own: a passkey, a code from an authenticator app, or one of the ten
one-use recovery codes that setting up the app gives. A device someone asks
Braino to remember skips the second step for 60 days. Two-factor sign-in is
always on, with no setting to turn it off; an account without a second factor
sets one up right after signing in, before any other page.

Passkeys belong to this instance's domain: `BRAINO_PUBLIC_HOST` when it is
set, otherwise the host the browser used. Passkeys made for another instance,
or for Hosted Braino, never work here, and changing `BRAINO_PUBLIC_HOST` to a
new domain stops every existing passkey. People then sign in with their
authenticator app or a recovery code, or an owner resets their second factor.

A lost second factor never waits on email, which an instance may not send:

- Someone with an authenticator app signs in with a recovery code.
- An owner chooses **Reset second factor** for that person on
  **Collaborators**. It removes their passkeys, authenticator app and recovery
  codes and signs them out; their password then signs them in, and they set up
  a new second factor before anything else.
- An owner can't reset their own. When the only owner has lost theirs, the
  operator resets it in the database, then the owner signs in with their
  password and sets up a new one:

```sh
docker compose exec postgres psql -U braino -d braino -v email=owner@example.com <<'SQL'
BEGIN;
DELETE FROM passkeys WHERE user_id = (SELECT id FROM users WHERE lower(email) = lower(:'email'));
DELETE FROM authenticator_apps WHERE user_id = (SELECT id FROM users WHERE lower(email) = lower(:'email'));
UPDATE users SET stamp = gen_random_uuid()::text, updated_at = now() WHERE lower(email) = lower(:'email');
COMMIT;
SQL
```

The password reset link that `/forgot-password` emails, when the workspace has
an email provider, replaces the password only: the second factor still
confirms the sign-in.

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

Each release, cut when a version bump merges to main and tagged `v<version>`,
publishes signed, SBOM-attested Linux AMD64 and ARM64 images at
`ghcr.io/brainoinc/braino`, `ghcr.io/brainoinc/braino-codelinker`, and
`ghcr.io/brainoinc/braino-plugin-host`.
