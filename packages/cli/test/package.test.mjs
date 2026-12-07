import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

describe("the braino package", () => {
  // The Release workflow publishes it to npm by trusted publishing, which signs
  // where it was built; npm refuses the publish unless package.json names the
  // same repository (it did for 0.1.76).
  it("names the repository it is published from", () => {
    expect(pkg.repository).toEqual({
      type: "git",
      url: "git+https://github.com/BrainoInc/braino.git",
      directory: "packages/cli",
    });
  });
});
