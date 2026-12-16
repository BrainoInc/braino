import { describe, expect, it } from "vitest";
import { base32, matchingStep, setupSecret, totpCode, totpUri } from "../totp.server";

// RFC 6238, appendix B: the SHA-1 secret is the ASCII "12345678901234567890",
// and its 8-digit codes end in the 6 digits an authenticator app shows.
const RFC_SECRET = Buffer.from("12345678901234567890");
const at = (seconds: number) => Math.floor(seconds / 30);

describe("authenticator codes", () => {
  it("match RFC 6238's test vectors", () => {
    expect(totpCode(RFC_SECRET, at(59))).toBe("287082");
    expect(totpCode(RFC_SECRET, at(1111111109))).toBe("081804");
    expect(totpCode(RFC_SECRET, at(1234567890))).toBe("005924");
    expect(totpCode(RFC_SECRET, at(2000000000))).toBe("279037");
  });

  it("accept a code from the step before or after, for clocks that drift, and no further", () => {
    const now = 1111111109 * 1000;
    const step = at(1111111109);
    expect(matchingStep(RFC_SECRET, totpCode(RFC_SECRET, step), now)).toBe(step);
    expect(matchingStep(RFC_SECRET, totpCode(RFC_SECRET, step - 1), now)).toBe(step - 1);
    expect(matchingStep(RFC_SECRET, totpCode(RFC_SECRET, step + 1), now)).toBe(step + 1);
    expect(matchingStep(RFC_SECRET, totpCode(RFC_SECRET, step - 2), now)).toBeNull();
    expect(matchingStep(RFC_SECRET, " 081 804 ", now)).toBe(step);
    expect(matchingStep(RFC_SECRET, "", now)).toBeNull();
    expect(matchingStep(RFC_SECRET, "abcdef", now)).toBeNull();
  });

  it("spell the secret in base32, as apps take it", () => {
    expect(base32(Buffer.from("12345678901234567890"))).toBe("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ");
    expect(totpUri(RFC_SECRET, "ana@example.com")).toBe(
      "otpauth://totp/Braino:ana%40example.com?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ&issuer=Braino&algorithm=SHA1&digits=6&period=30",
    );
  });

  it("give one address the same secret until its stamp changes, and no other address it", () => {
    process.env.DOCO_ENCRYPTION_KEY = "k".repeat(40);
    const a = setupSecret("ana@example.com", "stamp-1");
    expect(a).toHaveLength(20);
    expect(setupSecret("ana@example.com", "stamp-1")).toEqual(a);
    expect(setupSecret("ana@example.com", "stamp-2")).not.toEqual(a);
    expect(setupSecret("bo@example.com", "stamp-1")).not.toEqual(a);
  });
});
