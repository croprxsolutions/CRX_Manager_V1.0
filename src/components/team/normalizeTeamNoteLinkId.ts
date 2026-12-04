/** Normalize PostgreSQL's accepted UUID input spellings for stable save retries. */
export function normalizeTeamNoteLinkId(value: string): string | null {
  let uuid = value.trim();
  if (!uuid) return null;
  if (uuid.startsWith('{') && uuid.endsWith('}')) uuid = uuid.slice(1, -1);
  else if (/[{}]/.test(uuid)) return null;

  if (!/^[0-9a-f]{4}(?:-?[0-9a-f]{4}){7}$/i.test(uuid)) return null;
  const compact = uuid.replace(/-/g, '').toLowerCase();
  return `${compact.slice(0, 8)}-${compact.slice(8, 12)}-${compact.slice(12, 16)}-${compact.slice(16, 20)}-${compact.slice(20)}`;
}
