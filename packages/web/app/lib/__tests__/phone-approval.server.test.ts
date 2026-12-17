import { createTranslator } from "@braino/shared/i18n";
import { describe, expect, it } from "vitest";
import { browserName } from "../phone-approval.server";

// The phone's page names the browser a sign-in comes from, so the person can
// tell it is theirs before approving it. Ported from Hosted Braino.
describe("where a sign-in comes from", () => {
  it("names the browser and the system it runs on", () => {
    const names = {
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 Edg/130.0.0.0":
        "Edge on Windows",
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15":
        "Safari on a Mac",
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/130.0.6723.90 Mobile/15E148 Safari/604.1":
        "Chrome on an iPhone",
      "Mozilla/5.0 (X11; Linux x86_64; rv:132.0) Gecko/20100101 Firefox/132.0": "Firefox on Linux",
      "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36":
        "Chrome on Android",
      "curl/8.7.1": "an unknown browser",
    };
    for (const [ua, name] of Object.entries(names))
      expect(browserName(ua, createTranslator("en", {}))).toBe(name);
  });
});
