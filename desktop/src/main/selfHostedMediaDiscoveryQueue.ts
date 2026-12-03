// Optional startup media discovery reaches the guarded resolver, whose DNS permit is
// intentionally process-wide and rejecting. Queue only this best-effort work: session
// preparation, route installation, and view creation remain concurrent.
let discoveryTail: Promise<void> = Promise.resolve();

export function serializeOptionalMediaDiscovery(
  discover: () => Promise<string | null>,
  isStillCurrent?: () => boolean
): Promise<string | null> {
  const result = discoveryTail.then(() => (isStillCurrent?.() === false ? null : discover()));
  discoveryTail = result.then(
    () => undefined,
    () => undefined
  );
  return result;
}
