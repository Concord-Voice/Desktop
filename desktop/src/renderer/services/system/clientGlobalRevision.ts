// Tiny zero-import scalar module holding the monotonic accepted revision for
// device-global client preferences (Self-Hosted#113).
//
// Kept separate from `clientGlobalPreferencesSync.ts` so `preferencesSync.ts`
// never introduces a static import cycle or defeats lazy dynamic imports.

let lastAcceptedGlobalRevision = 0;

export function getLastAcceptedGlobalRevision(): number {
  return lastAcceptedGlobalRevision;
}

export function setLastAcceptedGlobalRevision(revision: number): void {
  if (Number.isInteger(revision) && revision > lastAcceptedGlobalRevision) {
    lastAcceptedGlobalRevision = revision;
  }
}

export function resetLastAcceptedGlobalRevision(): void {
  lastAcceptedGlobalRevision = 0;
}
