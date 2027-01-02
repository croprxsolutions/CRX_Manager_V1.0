/** The drafts without the one that was just saved, unless it was changed while it saved (#4390). */
export function withoutSavedDraft<T>(drafts: Record<string, T>, id: string, saved: T | undefined): Record<string, T> {
  if (drafts[id] !== saved) return drafts;
  const { [id]: _saved, ...others } = drafts;
  return others;
}
