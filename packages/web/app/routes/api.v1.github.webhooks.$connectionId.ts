import { GITHUB_APP_REQUIRED_MESSAGE } from "@braino/host";

/**
 * The webhook a personal access token once registered on its repository.
 * Braino syncs GitHub only through the GitHub App now, whose deliveries arrive
 * at /api/v1/plugins/github/events, so this one is refused without reading its
 * body. Refusing loses nothing: every sync is a full import, so the first one
 * through the App brings the workspace up to date, and finishing that
 * migration deletes this webhook from the repository.
 */
export async function action() {
  return Response.json(
    { error: GITHUB_APP_REQUIRED_MESSAGE, code: "github_app_required" },
    { status: 410 },
  );
}
