# Legacy Voice Join Refresh Design

**Date:** 2026-12-11
**Slug:** `legacy-voice-join-refresh`
**Status:** Ready for implementation

## Problem

Older control planes can emit a server-channel `voice_state_update` with `action: "joined"` and a username while omitting `connection_state` and participant detail fields. Desktop previously treated a username as proof that the delta was complete, leaving the channel roster with provisional avatar and mute state.

## Decision

Desktop treats a missing `connection_state` as the same compatibility signal as a missing username. It reuses the existing single-channel participant refresh, including its auth, snapshot, prune, and lifecycle fences. A joined event with `connection_state` remains delta-only.

## Scope

- Change the joined-event compatibility predicate.
- Prove a named legacy event is refreshed to the REST participant values.
- Prove a complete event does not request the endpoint.

The refresh continues to update `channelVoiceMembers`, its existing responsibility. It does not alter media participant lifecycle state.
