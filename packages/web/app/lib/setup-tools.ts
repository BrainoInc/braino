export type SetupTool = { name: string; use: string };
export const MAX_TOOLS = 20;
export const TOOL_NAME_LIMIT = 80;
export const TOOL_USE_LIMIT = 240;

// Both the agent and the review form submit the same list. Never turn
// arbitrary tool input into collection ids or installation instructions.
export function readTools(value: unknown): SetupTool[] | null {
  if (!Array.isArray(value) || value.length > MAX_TOOLS) return null;
  const tools: SetupTool[] = [];
  const names = new Set<string>();
  for (const row of value) {
    if (!row || typeof row.name !== "string" || typeof row.use !== "string") return null;
    const name = row.name.trim();
    const use = row.use.trim();
    if (
      !name ||
      name.length > TOOL_NAME_LIMIT ||
      !use ||
      use.length > TOOL_USE_LIMIT ||
      names.has(name.toLowerCase())
    )
      return null;
    names.add(name.toLowerCase());
    tools.push({ name, use });
  }
  return tools;
}
