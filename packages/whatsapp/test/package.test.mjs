import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

describe("the braino-whatsapp package", () => {
  // npm's trusted publishing refuses a package whose package.json does not name
  // the repository it was built in (see packages/cli/test/package.test.mjs).
  it("names the repository it is published from", () => {
    expect(pkg.repository).toEqual({
      type: "git",
      url: "git+https://github.com/BrainoInc/braino.git",
      directory: "packages/whatsapp",
    });
  });

  // The WhatsApp library is the part that touches the user's account, so a new
  // version of it arrives only by a reviewed change here, never by a range.
  it("pins the WhatsApp library to one exact version", () => {
    expect(pkg.dependencies.baileys).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it("loads the WhatsApp library it names", async () => {
    const whatsapp = await import("../src/whatsapp.mjs");
    expect(typeof whatsapp.openWhatsApp).toBe("function");
  });
});
