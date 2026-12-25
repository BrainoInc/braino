import { describe, expect, it } from "vitest";
import { readSetupLink, setupLink } from "~/lib/setup-link";

const token = "setup-token-with-more-than-thirty-two-characters";

describe("a setup link", () => {
  it("carries the setup token after the #, where no server or log sees it", () => {
    const link = setupLink("https://acme.braino.example", token);

    expect(link).toBe(`https://acme.braino.example/#setup=${token}`);
    expect(new URL(link).search).toBe("");
    expect(readSetupLink(new URL(link).hash)).toEqual({ token, values: {} });
  });

  it("can carry answers the person already gave, so they are not asked twice", () => {
    const link = setupLink("https://acme.braino.example/", token, {
      workspace_name: "Acme & Sons",
      workspace_handle: "acme",
      owner_name: "Ada Lovelace",
      owner_username: "ada",
      owner_email: "ada@example.com",
    });

    expect(readSetupLink(new URL(link).hash)).toEqual({
      token,
      values: {
        workspace_name: "Acme & Sons",
        workspace_handle: "acme",
        owner_name: "Ada Lovelace",
        owner_username: "ada",
        owner_email: "ada@example.com",
      },
    });
  });

  it("never carries a password or anything else the form does not prefill", () => {
    const read = readSetupLink(`#setup=${token}&password=hunter2&intent=signin&owner_name=Ada`);

    expect(read).toEqual({ token, values: { owner_name: "Ada" } });
  });

  it("carries who the workspace is for, and drops any other answer to that", () => {
    const link = setupLink("https://acme.braino.example/", token, {
      workspace_audience: "personal",
    });
    expect(readSetupLink(new URL(link).hash)?.values).toEqual({ workspace_audience: "personal" });
    expect(readSetupLink(`#setup=${token}&workspace_audience=team`)?.values).toEqual({
      workspace_audience: "team",
    });
    expect(readSetupLink(`#setup=${token}&workspace_audience=everyone`)?.values).toEqual({});
  });

  it("is not a setup link without a token", () => {
    expect(readSetupLink("")).toBeNull();
    expect(readSetupLink("#")).toBeNull();
    expect(readSetupLink("#setup=")).toBeNull();
    expect(readSetupLink("#owner_name=Ada")).toBeNull();
    expect(readSetupLink("#section-2")).toBeNull();
  });

  it("drops an answer too long to be one", () => {
    const read = readSetupLink(`#setup=${token}&owner_name=${"a".repeat(201)}`);

    expect(read).toEqual({ token, values: {} });
  });
});
