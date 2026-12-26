// The Workspace "constitution" — a free-form, workspace-level governing text
// that is shared with every agent granted access to the workspace when it
// bootstraps. It is the standing charter for how work is done across all
// of the workspace's collections.
//
// It says what to record and where, naming the collections a new workspace
// starts with, because Braino's agent instructions name none: a workspace may
// not have them, and its owner words its own (Alexander, 2026-10-21: "the
// instructions shouldn't make reference to it. The Constitutions should.").
//
// This is the SINGLE SOURCE OF TRUTH for the default text. New workspaces are
// seeded with it by `addWorkspaceByHandle` (packages/host/src/host.ts).
export const DEFAULT_WORKSPACE_CONSTITUTION = `Follow the policies of every collection in this workspace. They bind: when two seem to conflict, say so rather than picking one.

Document what a future collaborator, person or agent, would need for context: the reasoning behind decisions, the constraints that ruled out alternatives, and the rules that emerged. If it would be hard to reconstruct later, write it down now.

Record each chat as a Log in Agents chats, in one short line: who asked for what and what came of it.

Record each decision once in Decisions, with the question, the choice, the alternatives that lost and why. Assign one or more categories yourself based on what was decided. Reuse existing labels when they fit. For example, moving a step in onboarding can be both Product and Design. Set categories to ["Product", "Design"] on that one Decision.

Use Product for what users get, Design for their experience, Architecture for how the system works, Security for protection and access, and Business for commercial choices. Add other short categories when needed. Never include secrets.

When a decision changes a business process, change that process in Processes too, citing the decision's id.`;
