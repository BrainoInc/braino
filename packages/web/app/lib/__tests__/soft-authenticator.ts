// A passkey provider in software, for tests: it makes and uses ES256 passkeys
// the way iCloud Keychain does (no attestation, backed up, user verified), so
// the server's real WebAuthn checks run against it.
import { type KeyObject, createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import type {
  AuthenticationResponseJSON,
  PublicKeyCredentialCreationOptionsJSON,
  PublicKeyCredentialRequestOptionsJSON,
  RegistrationResponseJSON,
} from "@simplewebauthn/server";
import { isoCBOR } from "@simplewebauthn/server/helpers";

export const ICLOUD_KEYCHAIN = "fbfc3007-154e-4ecc-8c0b-6e020557d7bd";

interface Credential {
  privateKey: KeyObject;
  userHandle: string;
  counter: number;
}

const b64url = (bytes: Uint8Array | Buffer): string => Buffer.from(bytes).toString("base64url");

// User present, user verified, backup eligible, backed up.
const FLAGS = 0x01 | 0x04 | 0x08 | 0x10;
const ATTESTED = 0x40;

export class SoftAuthenticator {
  readonly credentials = new Map<string, Credential>();

  /** `origin` is the page the browser says the ceremony ran on. */
  constructor(
    private readonly origin: string,
    private readonly aaguid = ICLOUD_KEYCHAIN,
  ) {}

  private authData(rpID: string, flags: number, counter: number, attested?: Uint8Array): Buffer {
    const head = Buffer.alloc(37);
    createHash("sha256").update(rpID).digest().copy(head, 0);
    head.writeUInt8(flags, 32);
    head.writeUInt32BE(counter, 33);
    return Buffer.concat([head, attested ?? Buffer.alloc(0)]);
  }

  private clientData(type: string, challenge: string): Buffer {
    return Buffer.from(
      JSON.stringify({ type, challenge, origin: this.origin, crossOrigin: false }),
    );
  }

  /** navigator.credentials.create, for `options` a server made. */
  create(options: PublicKeyCredentialCreationOptionsJSON): RegistrationResponseJSON {
    const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
    const jwk = publicKey.export({ format: "jwk" });
    const cose = isoCBOR.encode(
      new Map<number, number | Uint8Array>([
        [1, 2],
        [3, -7],
        [-1, 1],
        [-2, Buffer.from(jwk.x ?? "", "base64url")],
        [-3, Buffer.from(jwk.y ?? "", "base64url")],
      ]),
    );
    const id = randomBytes(16);
    const idLength = Buffer.alloc(2);
    idLength.writeUInt16BE(id.length);
    const attested = Buffer.concat([
      Buffer.from(this.aaguid.replace(/-/g, ""), "hex"),
      idLength,
      id,
      Buffer.from(cose),
    ]);
    const authData = this.authData(options.rp.id ?? "", FLAGS | ATTESTED, 0, attested);
    const attestationObject = isoCBOR.encode(
      new Map<string, unknown>([
        ["fmt", "none"],
        ["attStmt", new Map()],
        ["authData", authData],
      ]) as never,
    );
    this.credentials.set(b64url(id), { privateKey, userHandle: options.user.id, counter: 0 });
    return {
      id: b64url(id),
      rawId: b64url(id),
      type: "public-key",
      response: {
        clientDataJSON: b64url(this.clientData("webauthn.create", options.challenge)),
        attestationObject: b64url(attestationObject),
        transports: ["internal", "hybrid"],
      },
      clientExtensionResults: {},
      authenticatorAttachment: "platform",
    };
  }

  /** navigator.credentials.get with one of this provider's passkeys. */
  get(
    options: PublicKeyCredentialRequestOptionsJSON,
    id = [...this.credentials.keys()][0] ?? "",
  ): AuthenticationResponseJSON {
    const credential = this.credentials.get(id);
    if (!credential) throw new Error(`no passkey ${id}`);
    const authData = this.authData(options.rpId ?? "", FLAGS, credential.counter);
    const clientDataJSON = this.clientData("webauthn.get", options.challenge);
    const signature = sign(
      "sha256",
      Buffer.concat([authData, createHash("sha256").update(clientDataJSON).digest()]),
      credential.privateKey,
    );
    return {
      id,
      rawId: id,
      type: "public-key",
      response: {
        clientDataJSON: b64url(clientDataJSON),
        authenticatorData: b64url(authData),
        signature: b64url(signature),
        userHandle: credential.userHandle,
      },
      clientExtensionResults: {},
      authenticatorAttachment: "platform",
    };
  }
}
