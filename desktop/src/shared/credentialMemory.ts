/** Replies of the `credential:*` channels (contract v51). Closed sets: the renderer branches on them. */
type SenderRefusal =
  | 'untrusted-sender'
  | 'not-foreground'
  | 'wrong-owner'
  | 'not-saas'
  | 'not-primary'
  | 'invalid-args';

export type RealmClaimResult =
  | { readonly status: 'ok' }
  | {
      readonly status: 'rejected';
      readonly reason: SenderRefusal | 'declined' | 'busy' | 'unreadable' | 'failed';
    };

/** `damaged` can be reset by the user; `unreadable` may pass by itself. */
export type AccountMemoryRefusal = 'unreadable' | 'damaged' | 'no-realm' | 'failed';

export type AccountRecall =
  | {
      readonly status: 'ok';
      readonly split: boolean;
      readonly publicKeys: readonly string[];
      /** The keys of every account that this device knows and that may be on this server. */
      readonly serverKeys: readonly string[];
    }
  | { readonly status: 'rejected'; readonly reason: SenderRefusal | AccountMemoryRefusal };

export type AccountRememberResult =
  | { readonly status: 'ok' }
  | { readonly status: 'rejected'; readonly reason: SenderRefusal | AccountMemoryRefusal };

export interface AccountRememberRequest {
  readonly names: readonly string[];
  readonly publicKey: string;
  /** The key opened under a `split-auth-wrap-v1` descriptor. */
  readonly split: boolean;
}
