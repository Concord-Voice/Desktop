# Restore disappearing Airspace — design

## Problem

In Desktop `v1.0.0-7c70464` and current `main` (`e646e8216`), the **Explore Airspace** button appears briefly on reload and then disappears. Navigating directly to `/app/airspace` redirects back to `/app`, and the Airspace directory tab in Server Settings is hidden.

## Root Cause

On reload, `useClientConfigStore.serverCapabilities` starts `null`. `isAirspaceUnsupported(null)` fails open (`false`), so Airspace renders initially.

When `ClientConfigService.refreshServiceDescriptor()` fetches `GET /api/v1/service/descriptor`, `parseServiceDescriptor()` preserves `descriptor.capabilities.airspaceSupported` (`desktop/src/shared/serviceDescriptor.ts`). However, when `refreshServiceDescriptor()` constructs the object passed to `ServerCapabilitiesSchema.safeParse(...)`, it omits `features.airspaceSupported`. Because Zod strips omitted optional keys to `undefined`, calling `this.applyServerCapabilities(capParsed.data)` overwrites `serverCapabilities` with `features.airspaceSupported === undefined`. `isAirspaceUnsupported(capabilities)` (`capabilities !== null && capabilities.features.airspaceSupported !== true`) then flips to `true`, hiding Airspace everywhere and redirecting `/app/airspace` to `/app`.

This is the same class of omission fixed for `auth.passkeysSupported` in PR #650 (`41affd321`).

## Design

Forward `airspaceSupported: descriptor.capabilities.airspaceSupported` inside the `features` object passed to `ServerCapabilitiesSchema.safeParse(...)` in `ClientConfigService.refreshServiceDescriptor()` (`desktop/src/renderer/services/system/clientConfigService.ts`).

No schema, backend, or UI changes are needed.

## Acceptance Criteria

- `refreshServiceDescriptor()` preserves `features.airspaceSupported: true` in `useClientConfigStore` and `isAirspaceUnsupported(...)` returns `false`.
- `refreshServiceDescriptor()` preserves `features.airspaceSupported: false` in `useClientConfigStore` and `isAirspaceUnsupported(...)` returns `true`.
- In a concurrent `fetch()` where `/api/v1/server/capabilities` resolves before `/api/v1/service/descriptor` (both with `airspaceSupported: true`), `features.airspaceSupported` remains `true` and `isAirspaceUnsupported(...)` remains `false`.
- Unit tests, typecheck, lint, format check, and changelog gate pass.
