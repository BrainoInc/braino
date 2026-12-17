import { expect } from "vitest";

// Alexander, 2026-10-21: "What if a workspace doesn't have those collections?
// Again, the instructions shouldn't make reference to it. The Constitutions
// should." What to record, and in which collection, is the workspace's
// constitution's to say, so every agent surface names no collection and sends
// the agent to the constitution instead; tests hold each one to this check.
export const COLLECTION_NAMES = [
  "Agents chats",
  "Product decisions",
  "Design decisions",
  "Architectural decisions",
  "Processes",
];

export function expectConstitutionLed(text: string): void {
  for (const name of COLLECTION_NAMES) expect(text, name).not.toContain(name);
  expect(text).toContain("constitution");
}
