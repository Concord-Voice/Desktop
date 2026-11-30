# Desktop v0.4.1 server compatibility notes

Desktop v0.4.1 recognizes a storage-capacity refusal only when the server includes
the affected message nonce and conversation scope. Encrypted calls require media
encryption v6, and the account-erasure flow for accounts pending email verification
requires the server's owned-server preview route.

Correct the v0.4.1 changelog entry and its corresponding GitHub release notes.
The text should identify each server requirement without promising that a
particular server package has shipped it. The change is limited to release copy.
