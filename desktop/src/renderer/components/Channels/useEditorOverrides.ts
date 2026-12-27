import { useEffect, useRef } from 'react';

/** Tie initial and retry reads to this editor, independent of other readers of the same scope. */
export function useEditorOverrides(
  open: boolean,
  serverId: string,
  id: string,
  load: (id: string, owner: AbortSignal) => Promise<void>
) {
  const ownerRef = useRef<AbortController | null>(null);
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    ownerRef.current = controller;
    void load(id, controller.signal);
    return () => {
      ownerRef.current = null;
      controller.abort();
    };
  }, [open, serverId, id, load]);

  return () => {
    if (ownerRef.current) void load(id, ownerRef.current.signal);
  };
}
