import { withTransaction } from "@braino/db";

// Ported from hosted Braino (packages/web/app/lib/workspace-export.server.ts).

// Content portability uses the authored records and their immutable history.
// Select source content explicitly: collection settings and connector rows
// can carry encrypted credentials, and chats belong to individual people.
const inCollections = "collection_id = ANY($1::text[])";
const inChangesets = `tx_id IN (SELECT tx_id FROM changesets WHERE ${inCollections})`;
const contentQueries = {
  collections: `SELECT id, handle, workspace_id, owner_id, visibility, goal, default_node_lifecycle,
    data->>'template_handle' AS template_handle, created_at, updated_at
    FROM collections WHERE id = ANY($1::text[]) ORDER BY handle`,
  collection_users: `SELECT collection_id, user_id, role, write_types FROM collection_users WHERE ${inCollections}`,
  nodes: `SELECT * FROM nodes WHERE ${inCollections}`,
  edges: `SELECT * FROM edges WHERE ${inCollections}`,
  policies: `SELECT * FROM policies WHERE ${inCollections}`,
  changesets: `SELECT * FROM changesets WHERE ${inCollections}`,
  node_versions: `SELECT * FROM node_versions WHERE ${inChangesets}`,
  edge_versions: `SELECT * FROM edge_versions WHERE ${inChangesets}`,
  audit_events: `SELECT * FROM audit_events WHERE ${inCollections}`,
  code_files: `SELECT collection_id, repo, path, sha, size, content, omitted FROM code_files WHERE ${inCollections}`,
  notion_pages: `SELECT collection_id, page_id, object, parent_id, parent_type, title, icon, url,
    properties, markdown, truncated, created_time, last_edited_time, last_edited_by FROM notion_pages WHERE ${inCollections}`,
  notion_links: `SELECT * FROM notion_links WHERE ${inCollections}`,
  notion_users: `SELECT * FROM notion_users WHERE ${inCollections}`,
  google_drive_roots: `SELECT collection_id, root_id, kind, name FROM google_drive_roots WHERE ${inCollections}`,
  google_drive_files: `SELECT collection_id, file_id, root_id, kind, mime_type, name, parent_id, drive_id,
    web_view_link, modified_time, modified_by, size, markdown, truncated, omitted FROM google_drive_files WHERE ${inCollections}`,
  google_drive_links: `SELECT * FROM google_drive_links WHERE ${inCollections}`,
  group_chat_channels: `SELECT collection_id, channel_id, name, topic, purpose, archived FROM group_chat_channels WHERE ${inCollections}`,
  group_chat_members: `SELECT * FROM group_chat_members WHERE ${inCollections}`,
  group_chat_messages: `SELECT collection_id, channel_id, ts, thread_ts, author_id, subtype, text, files,
    edited_ts, posted_at FROM group_chat_messages WHERE ${inCollections}`,
};

export function exportWorkspace(
  workspace: { id: string; handle: string },
  ownerId: string,
  request: Request,
) {
  const filename = workspace.handle.replace(/[^a-zA-Z0-9._-]/g, "-");
  const headers = {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Disposition": `attachment; filename="${filename}.workspace.json"`,
    "Cache-Control": "private, no-store",
  };
  if (request.method === "HEAD") return new Response(null, { headers });
  const stream = new TransformStream<Uint8Array, Uint8Array>();
  const writer = stream.writable.getWriter();
  const encoder = new TextEncoder();
  const write = (chunk: string) => writer.write(encoder.encode(chunk));

  // One database snapshot from the permission check through the last row.
  // Backpressure bounds memory even for workspaces with large source mirrors.
  void withTransaction(async (c) => {
    await c.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const {
      rows: [details],
    } = await c.query(
      `SELECT w.id, w.handle, w.name, w.constitution, w.pr_brief_line, w.times_public,
              w.times_timezone, w.created_at, w.updated_at
         FROM workspaces w JOIN workspace_users m ON m.workspace_id = w.id
        WHERE w.id = $1 AND w.handle = $2 AND m.user_id = $3 AND m.role = 'owner'`,
      [workspace.id, workspace.handle, ownerId],
    );
    if (!details) throw new Error("Workspace ownership changed before export");
    const { rows: members } = await c.query(
      "SELECT user_id, role, write_types, joined_at FROM workspace_users WHERE workspace_id = $1 ORDER BY user_id",
      [workspace.id],
    );
    // A legacy collection can live here but belong to another person. An
    // owner-tier export needs direct ownership or an owner grant on it.
    const { rows: owned } = await c.query<{ id: string }>(
      `SELECT id FROM collections d WHERE workspace_id = $1 AND deleted_at IS NULL AND
        (owner_id = $2 OR EXISTS (SELECT FROM workspace_users w WHERE w.workspace_id = d.owner_id AND w.user_id = $2 AND w.role = 'owner')
         OR EXISTS (SELECT FROM collection_users u WHERE u.collection_id = d.id AND u.user_id = $2 AND u.role = 'owner'))`,
      [workspace.id, ownerId],
    );
    const ids = owned.map(({ id }) => id);
    await write(
      `{"version":1,"workspace":${JSON.stringify(details)},"members":${JSON.stringify(members)}`,
    );
    for (const [key, query] of Object.entries(contentQueries)) {
      await write(`,"${key}":[`);
      await c.query(
        `DECLARE export_rows NO SCROLL CURSOR FOR SELECT row_to_json(r)::text AS json FROM (${query}) r`,
        [ids],
      );
      let comma = "";
      for (;;) {
        const { rows } = await c.query<{ json: string }>("FETCH FORWARD 32 FROM export_rows");
        if (rows.length === 0) break;
        await write(comma + rows.map((row) => row.json).join(","));
        comma = ",";
      }
      await c.query("CLOSE export_rows");
      await write("]");
    }
  })
    .then(async () => {
      await write("}");
      await writer.close();
    })
    .catch((error) => writer.abort(error));

  return new Response(
    stream.readable.pipeThrough(new TransformStream(), { signal: request.signal }),
    { headers },
  );
}
