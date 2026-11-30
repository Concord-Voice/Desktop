# Voice override compatibility

## Problem

The Desktop override editor offers `View Text Channels` for voice channels, but the control plane accepts voice visibility through `View Voice Channels` instead.

## Accepted behavior

- Text and bulletin override editors retain `View Text Channels`.
- Voice override editors omit that row and use the voice-specific catalog.
- Saving an override drops bits outside the server's pinned per-type set, including bit 10 on voice and bit 62 everywhere.
- Category editors retain the union needed by both channel types.
- Hosted must wait for a merged Desktop main revision before updating its pin.

## Boundaries

This is a pinned client fallback only. It does not add server capability negotiation, change server-side validation, or alter delegation behavior. A typed `invalid_override_bits` rejection is displayed as a stale-override message; all other refusal copy is unchanged.

## Verification

Catalog tests cover text/voice visibility and exact save masks; a panel test covers cleaning the stale voice bit on save.
