import { useState } from 'react';

/** Which New Order lines have their notes box open: screen state only, by line key, never in the line or the draft. */
export function useOpenNotes() {
  const [opened, setOpened] = useState<ReadonlySet<string>>(new Set());
  return {
    isOpen: (item: { _key: string; notes: string | null }) => !!item.notes || opened.has(item._key),
    open: (key: string) => setOpened((now) => new Set(now).add(key)),
  };
}
