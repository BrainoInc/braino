#!/usr/bin/env bash

set -euo pipefail

root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
cd "$root"

pnpm run build:packages
pnpm --filter @braino/db exec vitest run \
  src/__tests__/schema-apply-once.test.ts
pnpm --filter @braino/host exec vitest run \
  src/__tests__/single-workspace.real-db.test.ts \
  src/__tests__/workspace-admin.real-db.test.ts \
  src/__tests__/times.real-db.test.ts \
  src/__tests__/collaborators.real-db.test.ts \
  src/__tests__/changesets.real-db.test.ts \
  src/__tests__/workspace-search.real-db.test.ts \
  src/__tests__/mcp-oauth.real-db.test.ts \
  src/__tests__/mcp-core.real-db.test.ts \
  src/__tests__/incoming-webhooks.real-db.test.ts \
  src/__tests__/github-connections.real-db.test.ts
pnpm --filter @braino/web exec vitest run \
  app/lib/__tests__/self-hosted-compose.test.ts \
  app/design-language.test.ts \
  app/admin-console.test.ts \
  app/routes/onboarding.real-db.test.ts \
  app/routes/oauth-metadata.test.ts \
  app/routes/oauth-endpoints.test.ts \
  app/routes/oauth-authorize.test.ts \
  app/routes/mcp-route.test.ts

if [[ "${BRAINO_CONFORMANCE_SKIP_DOCKER:-}" == "1" ]]; then
  echo "Braino v0.1 logic conformance passed; Docker proof skipped by request."
  exit 0
fi

command -v docker >/dev/null || {
  echo "conformance: Docker is required" >&2
  exit 1
}
docker compose version >/dev/null

started_at=$(date +%s)
runtime=$(mktemp -d "${TMPDIR:-/tmp}/braino-conformance.XXXXXX")
project="braino-conformance-$$"
image="braino:conformance-$$"
codelinker_image="braino-codelinker:conformance-$$"
plugin_host_image="braino-plugin-host:conformance-$$"
port=${BRAINO_CONFORMANCE_PORT:-3210}

cleanup() {
  if [[ -d "$runtime" ]]; then
    (
      cd "$runtime"
      docker compose down -v --remove-orphans >/dev/null 2>&1 || true
    )
    docker image rm "$image" >/dev/null 2>&1 || true
    docker image rm "$codelinker_image" >/dev/null 2>&1 || true
    docker image rm "$plugin_host_image" >/dev/null 2>&1 || true
    find "$runtime" -mindepth 1 -delete
    rmdir "$runtime"
  fi
}
trap cleanup EXIT

git archive --format=tar HEAD | tar -xf - -C "$runtime"
cd "$runtime"

export COMPOSE_PROJECT_NAME="$project"
export BRAINO_IMAGE="$image"
export BRAINO_CODELINKER_IMAGE="$codelinker_image"
export BRAINO_PLUGIN_HOST_IMAGE="$plugin_host_image"
export BRAINO_POSTGRES_PASSWORD="conformance-postgres-$project"
export DOCO_ENCRYPTION_KEY="conformance-encryption-key-$project-000000000000"
export BRAINO_SETUP_TOKEN="conformance-setup-token-$project-000000000000000"
export BRAINO_CODELINKER_API_TOKEN="conformance-codelinker-token-$project-000000000000"
export BRAINO_PLUGIN_HOST_API_TOKEN="conformance-plugin-host-token-$project-000000000000"
export BRAINO_HTTP_PORT="$port"
export BRAINO_PUBLIC_HOST="http://localhost:$port"
export COMPOSE_FILE=compose.yml:compose.conformance.yml
export COMPOSE_PROFILES=conformance

docker compose build app codelinker plugin-host
if [[ "${BRAINO_CONFORMANCE_PRUNE_BUILD_CACHE:-}" == "1" ]]; then
  docker builder prune --force >/dev/null
fi
docker compose up -d --wait
origin="http://localhost:$port"
curl --fail --silent --show-error "$origin/healthz" >/dev/null
docker compose exec -T app node --input-type=module -e '
  const response = await fetch("http://codelinker:8080/healthz");
  if (!response.ok) process.exit(1);
'
docker compose exec -T app node --input-type=module -e '
  const response = await fetch("http://plugin-host:8080/healthz");
  if (!response.ok) process.exit(1);
'

cookies="$runtime/cookies.txt"
curl --fail --silent --show-error -c "$cookies" "$origin/" >/dev/null
setup_status=$(curl --silent --show-error -o "$runtime/setup-response" -w '%{http_code}' \
  -b "$cookies" -c "$cookies" -X POST "$origin/?index" \
  -H 'Content-Type: application/x-www-form-urlencoded' \
  --data-urlencode 'intent=setup' \
  --data-urlencode 'workspace_name=Conformance Workspace' \
  --data-urlencode 'workspace_handle=conformance' \
  --data-urlencode 'owner_name=Conformance Owner' \
  --data-urlencode 'owner_username=conformance-owner' \
  --data-urlencode 'owner_email=owner@conformance.invalid' \
  --data-urlencode "setup_token=$BRAINO_SETUP_TOKEN" \
  --data-urlencode 'password=conformance-owner-password')
[[ "$setup_status" == "302" || "$setup_status" == "303" ]]

# Two-factor sign-in (decision_01M9ZGPJ63P6Z2W25G513750AW): the owner sets up a
# second factor before any other page. The password just chosen still counts,
# so a code from the authenticator app the page offers is all it takes.
factor_gate=$(curl --silent --show-error -o /dev/null -w '%{http_code} %{redirect_url}' \
  -b "$cookies" "$origin/")
[[ "$factor_gate" == "302 $origin/secure-account?next=%2F" ]]
curl --fail --silent --show-error -b "$cookies" -c "$cookies" \
  "$origin/secure-account?change=authenticator&next=%2F" >"$runtime/secure-account.html"
totp_code=$(node -e '
  const crypto = require("node:crypto");
  const html = require("node:fs").readFileSync(process.argv[1], "utf8");
  const key = /<code[^>]*>([A-Z2-7 ]{20,})<\/code>/.exec(html)?.[1]?.replace(/ /g, "");
  if (!key) process.exit(1);
  let bits = "";
  for (const c of key) bits += "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".indexOf(c).toString(2).padStart(5, "0");
  const secret = Buffer.from(bits.match(/.{8}/g).map((b) => Number.parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000)));
  const mac = crypto.createHmac("sha1", secret).update(counter).digest();
  const n = (mac.readUInt32BE(mac[mac.length - 1] & 15) & 0x7fffffff) % 1000000;
  process.stdout.write(String(n).padStart(6, "0"));
' "$runtime/secure-account.html")
factor_status=$(curl --silent --show-error -o /dev/null -w '%{http_code} %{redirect_url}' \
  -b "$cookies" -c "$cookies" -X POST "$origin/secure-account" \
  -H 'Content-Type: application/x-www-form-urlencoded' \
  --data-urlencode 'change=authenticator' \
  --data-urlencode 'next=/' \
  --data-urlencode "code=$totp_code")
[[ "$factor_status" == "302 $origin/recovery-codes" ]]
curl --fail --silent --show-error -b "$cookies" "$origin/recovery-codes" >"$runtime/recovery-codes.html"
grep -q 'Save your recovery codes' "$runtime/recovery-codes.html"
codes_saved=$(curl --silent --show-error -o /dev/null -w '%{http_code}' \
  -b "$cookies" -c "$cookies" -X POST "$origin/recovery-codes")
[[ "$codes_saved" == "302" || "$codes_saved" == "303" ]]

# A fresh workspace is sent to Defaults. The chat and embedding providers are
# chosen and verified independently before Braino opens the workspace.
model_gate=$(curl --silent --show-error -o /dev/null -w '%{http_code} %{redirect_url}' \
  -b "$cookies" "$origin/")
[[ "$model_gate" == "302 $origin/admin/defaults" ]]
curl --fail --silent --show-error -b "$cookies" "$origin/admin/defaults" >"$runtime/defaults-setup"
grep -q 'Complete AI setup' "$runtime/defaults-setup"
curl --fail --silent --show-error -b "$cookies" \
  "$origin/admin/defaults/chat" >"$runtime/chat-providers"
grep -q 'Ollama Chat' "$runtime/chat-providers"
chat_status=$(curl --silent --show-error -o "$runtime/chat-provider-response" \
  -w '%{http_code}' -b "$cookies" -X POST "$origin/admin/defaults/chat" \
  -H 'Content-Type: application/x-www-form-urlencoded' \
  --data-urlencode 'intent=use' \
  --data-urlencode 'provider=ollama-chat' \
  --data-urlencode 'model=qwen3.5:4b')
[[ "$chat_status" == "302" || "$chat_status" == "303" ]]
embedding_status=$(curl --silent --show-error -o "$runtime/embedding-provider-response" \
  -w '%{http_code}' -b "$cookies" -X POST "$origin/admin/defaults/embedding" \
  -H 'Content-Type: application/x-www-form-urlencoded' \
  --data-urlencode 'intent=use' \
  --data-urlencode 'provider=ollama-embedding' \
  --data-urlencode 'model=embeddinggemma-2:270m')
[[ "$embedding_status" == "302" || "$embedding_status" == "303" ]]

# Once self-hosted providers are ready, the initial owner chooses how to start.
# A stale Skip must leave the step unchanged. Skip from the connection page instead.
guide=$(curl --silent --show-error -o /dev/null -w '%{http_code} %{redirect_url}' \
  -b "$cookies" "$origin/")
[[ "$guide" == "302 $origin/onboarding" ]]
curl --fail --silent --show-error -b "$cookies" "$origin/onboarding" >"$runtime/guide"
grep -q 'Connect your agent' "$runtime/guide"
grep -q 'Continue' "$runtime/guide"
grep -q 'Skip' "$runtime/guide"
guide_step() {
  local result
  result=$(curl --fail --silent --show-error -o /dev/null -w '%{http_code} %{redirect_url}' \
    -b "$cookies" "$origin/onboarding" -H "Origin: $origin" --data "$1")
  [[ "$result" == "302 $origin$2" ]]
}
guide_step 'intent=skip' /onboarding
guide_step 'intent=agent&run=local' /onboarding
curl --fail --silent --show-error -b "$cookies" "$origin/onboarding" >"$runtime/guide"
grep -q 'Is this workspace for personal use or for a team?' "$runtime/guide"
guide_step 'intent=audience&audience=personal' /onboarding
curl --fail --silent --show-error --location -b "$cookies" "$origin/onboarding" >"$runtime/guide"
grep -q 'Waiting for your agent to connect' "$runtime/guide"
guide_step 'intent=skip&from=connect' /onboarding
curl --fail --silent --show-error -b "$cookies" "$origin/onboarding" >"$runtime/guide"
grep -q 'Choose which collections to add' "$runtime/guide"
guide_step 'intent=collections&collection=braino.documents' /onboarding
guide_step 'intent=apps' /

# The owner has immediate access without connecting an agent.
curl --fail --silent --show-error -b "$cookies" "$origin/?view=workspace" >"$runtime/dashboard"
grep -q 'Add a collection' "$runtime/dashboard"
curl --fail --silent --show-error -b "$cookies" "$origin/admin" >"$runtime/admin"
grep -q 'Workspace administration' "$runtime/admin"

# Use an agent for the first note. The credential stays in the test container.
docker compose exec -T app node --input-type=module -e '
  import { closePool, withClient } from "@braino/db";
  import { createMcpToken, revokeMcpToken } from "@braino/host";
  const member = await withClient(async (client) =>
    (await client.query("SELECT user_id, workspace_id FROM workspace_users")).rows[0]);
  const userId = member.user_id;
  const { accessToken, tokenId } = await withClient((client) =>
    createMcpToken(client, { workspaceId: member.workspace_id, userId, label: "Conformance" }));
  try {
    const response = await fetch("http://127.0.0.1:3000/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + accessToken },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: {
        name: "braino_capture",
        arguments: { collection: "conformance-agents-chats", type: "log", body: {
          prose: "Checked first-run setup.", verb: "chatted", happened_at: new Date().toISOString()
        } }
      } })
    });
    const result = (await response.json()).result;
    if (!response.ok || result?.isError || !result?.structuredContent) throw Error("First note failed");
  } finally {
    await withClient((client) => revokeMcpToken(client, { userId, tokenId }));
    await closePool();
  }
'
grep -q 'Sources' "$runtime/admin"
grep -q 'Defaults' "$runtime/admin"
grep -q 'Extensions' "$runtime/admin"
grep -q 'Agent access' "$runtime/admin"
# Defaults shows the providers now in use. Extensions are found on the
# marketplace alone, so the old store address leads there, and the instance
# keeps only what it installed.
curl --fail --silent --show-error -b "$cookies" \
  "$origin/admin/defaults" >"$runtime/management-defaults.html"
grep -q 'Ollama Chat' "$runtime/management-defaults.html"
grep -q 'Ollama Embeddings' "$runtime/management-defaults.html"
plugins_home=$(curl --silent --show-error -o /dev/null -w '%{http_code} %{redirect_url}' \
  -b "$cookies" "$origin/extensions")
[[ "$plugins_home" == "301 https://marketplace.braino.xyz/" ]]
curl --fail --silent --show-error -b "$cookies" \
  "$origin/extensions/installed" >"$runtime/management-extensions.html"
grep -q 'Installed extensions' "$runtime/management-extensions.html"
curl --fail --silent --show-error -b "$cookies" \
  "$origin/integrations" >"$runtime/management-sources.html"
grep -q 'Sources' "$runtime/management-sources.html"
curl --fail --silent --show-error -b "$cookies" \
  "$origin/mcp-tokens" >"$runtime/management-agent-access.html"
grep -q 'Connect an agent' "$runtime/management-agent-access.html"
curl --fail --silent --show-error \
  "$origin/.well-known/oauth-protected-resource/mcp" >"$runtime/oauth-resource.json"
grep -q '"resource":"http://localhost:' "$runtime/oauth-resource.json"
grep -q '"braino:mcp"' "$runtime/oauth-resource.json"
curl --fail --silent --show-error \
  -H 'Content-Type: application/json' \
  --data '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' \
  "$origin/mcp" >"$runtime/mcp-tools.json"
grep -q '"braino_profile"' "$runtime/mcp-tools.json"
grep -q '"securitySchemes"' "$runtime/mcp-tools.json"
second_setup_status=$(curl --silent --show-error -o "$runtime/second-setup-response" \
  -w '%{http_code}' -b "$cookies" -X POST "$origin/?index" \
  -H 'Content-Type: application/x-www-form-urlencoded' --data-urlencode 'intent=setup')
[[ "$second_setup_status" == "200" ]]
grep -q 'Braino is already initialized.' "$runtime/second-setup-response"

curl --fail --silent --show-error -b "$cookies" \
  "$origin/api/v1/collections.json" >"$runtime/collections.json"
collection_handle=$(node -e '
  const fs = require("node:fs");
  const body = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
  const collection = body.collections.find((entry) => entry.handle.endsWith("-glossary"));
  if (!collection) process.exit(1);
  process.stdout.write(collection.handle);
' "$runtime/collections.json")
curl --fail --silent --show-error -b "$cookies" \
  -H 'Content-Type: application/json' \
  --data '{"operations":[{"op":"create","node_type":"reference","body":{"lifecycle":"drafting","prose":"Braino v0.1 conformance record"}}],"reason":"v0.1 clean-boot proof"}' \
  "$origin/$collection_handle/api/changesets.json" >"$runtime/changeset.json"
grep -q '"ok":true' "$runtime/changeset.json"
curl --fail --silent --show-error -b "$cookies" \
  "$origin/api/v1/search.json?q=v0.1%20conformance" >"$runtime/search.json"
grep -q 'Braino v0.1 conformance record' "$runtime/search.json"
docker compose exec -T app node --input-type=module -e '
  import { withClient } from "@braino/db";
  import { getSingleWorkspaceState, publishTimesEdition } from "@braino/host";
  const state = await withClient(getSingleWorkspaceState);
  if (!state.initialized) process.exit(1);
  await withClient((client) => publishTimesEdition(client, {
    workspaceId: state.workspace.id,
    at: new Date(),
    baseUrl: process.env.BRAINO_PUBLIC_HOST,
  }));
'
curl --fail --silent --show-error --location -b "$cookies" "$origin/times" >"$runtime/times"
grep -q 'The Conformance Workspace Times' "$runtime/times"
docker compose exec -T app node --input-type=module -e '
  const response = await fetch("http://qdrant:6333/collections/braino_records");
  if (!response.ok) process.exit(1);
  const body = await response.json();
  if (Number(body.result?.points_count ?? 0) < 1) process.exit(1);
'

./braino doctor >/dev/null
./braino backup "$runtime/conformance-backup.tar.gz" >/dev/null
docker compose exec -T postgres psql --username braino --dbname braino \
  -c "DELETE FROM nodes WHERE prose = 'Braino v0.1 conformance record'" >/dev/null
deleted=$(docker compose exec -T postgres psql --username braino --dbname braino --tuples-only --no-align \
  -c "SELECT count(*) FROM nodes WHERE prose = 'Braino v0.1 conformance record'")
[[ "$deleted" == "0" ]]
./braino restore "$runtime/conformance-backup.tar.gz" --force >/dev/null
restored=$(docker compose exec -T postgres psql --username braino --dbname braino --tuples-only --no-align \
  -c "SELECT count(*) FROM nodes WHERE prose = 'Braino v0.1 conformance record'")
[[ "$restored" == "1" ]]
curl --fail --silent --show-error "$origin/healthz" >/dev/null

elapsed=$(( $(date +%s) - started_at ))
if (( elapsed >= 600 )); then
  echo "conformance: clean-machine proof took ${elapsed}s; the v0.1 limit is under 600s" >&2
  exit 1
fi
echo "Braino v0.1 conformance passed in ${elapsed}s."
