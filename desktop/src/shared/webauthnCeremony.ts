// The `webauthn:ceremony` payloads (IPC contract v43). Binary fields cross as
// base64url, in the WebAuthn Level 3 JSON shapes, so main can validate them as
// plain data. Import-free and types only: the preload inlines it.

export interface CeremonyDescriptorJSON {
  type: 'public-key';
  id: string;
  transports?: string[];
}

export interface CeremonyRequestOptionsJSON {
  challenge: string;
  timeout?: number;
  rpId: string;
  allowCredentials?: CeremonyDescriptorJSON[];
  userVerification?: string;
}

export interface CeremonyCreationOptionsJSON {
  challenge: string;
  timeout?: number;
  rp: { id: string; name: string };
  user: { id: string; name: string; displayName: string };
  pubKeyCredParams: { type: 'public-key'; alg: number }[];
  excludeCredentials?: CeremonyDescriptorJSON[];
  authenticatorSelection?: {
    authenticatorAttachment?: string;
    residentKey?: string;
    requireResidentKey?: boolean;
    userVerification?: string;
  };
  attestation?: string;
}

export type WebAuthnCeremonyRequest =
  | { kind: 'create'; options: CeremonyCreationOptionsJSON }
  | { kind: 'get'; options: CeremonyRequestOptionsJSON };

/** What Chromium's `PublicKeyCredential.toJSON()` returns; only the fields Concord reads. */
export interface CeremonyCredentialJSON {
  id: string;
  rawId: string;
  type: string;
  response: {
    clientDataJSON: string;
    attestationObject?: string;
    authenticatorData?: string;
    signature?: string;
    userHandle?: string;
  };
}

export type WebAuthnCeremonyResult =
  | { status: 'ok'; credential: CeremonyCredentialJSON }
  | {
      status: 'error';
      /** A DOMException name. */
      name: string;
      message: string;
      /** How long the authenticator took to refuse; null when it was not the authenticator. */
      elapsedMs: number | null;
    };
