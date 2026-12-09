import { describe, expect, it } from "vitest";
import { gatewayOrigin, ownAppAddresses, ownAppPermissions } from "../own-github-app";

describe("a team's own GitHub App", () => {
  it("only reads when it doesn't run the auditor", () => {
    expect(ownAppPermissions(false)).toEqual([
      { name: "Metadata", access: "Read-only" },
      { name: "Contents", access: "Read-only" },
      { name: "Issues", access: "Read-only" },
      { name: "Pull requests", access: "Read-only" },
    ]);
  });

  it("writes checks and pull requests only to run the auditor", () => {
    const permissions = ownAppPermissions(true);
    expect(permissions).toContainEqual({ name: "Pull requests", access: "Read and write" });
    expect(permissions).toContainEqual({ name: "Checks", access: "Read and write" });
    expect(permissions.filter((p) => p.access === "Read and write")).toHaveLength(2);
  });

  it("takes only a public HTTPS gateway address", () => {
    expect(gatewayOrigin(" https://gateway.example.com/anything ")).toBe(
      "https://gateway.example.com",
    );
    expect(gatewayOrigin("http://gateway.example.com")).toBeNull();
    expect(gatewayOrigin("https://localhost")).toBeNull();
    expect(gatewayOrigin("gateway")).toBeNull();
    expect(gatewayOrigin("")).toBeNull();
  });

  it("points the App at the gateway's setup and event addresses", () => {
    expect(ownAppAddresses("https://gateway.example.com")).toEqual({
      setup: "https://gateway.example.com/v1/providers/github/setup",
      webhook: "https://gateway.example.com/v1/providers/github/events",
    });
  });
});
