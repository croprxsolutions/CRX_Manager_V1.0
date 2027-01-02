import type { BadgeVariant } from '../components/ui/Badge';

type Level = string | null | undefined;

// A line's booking level (T1.1): its own level when set, else its section's; 'none' = Just quoting.
// Same rule as the database: NULLIF(COALESCE(quote_items.confidence, quote_sections.confidence), 'none').
export function effectiveLineLevel(item: { confidence?: Level }, section: { confidence?: Level }): 'firm' | 'maybe' | null {
  const level = item.confidence ?? section.confidence ?? null;
  return level === 'firm' || level === 'maybe' ? level : null;
}

// Keep the database status for all actions. Only a saved Firm line earns the Booked label. A section read
// with its lines counts its lines' levels; one read without them (or with none) counts its own.
export function quoteDisplayStatus(status: string, sections?: { confidence?: Level; quote_items?: { confidence?: Level }[] }[]): string {
  if (status !== 'sent') return status;
  const levels = (sections ?? []).flatMap((s) => (s.quote_items?.length
    ? s.quote_items.map((item) => effectiveLineLevel(item, s)) : [s.confidence]));
  if (levels.includes('firm')) return 'booked';
  return levels.includes('maybe') ? 'maybe' : 'presented';
}

const SPECIAL: Record<string, string> = {
  closed_by_application: 'Fulfilled',
  closed_short: 'Closed short',
};

export function quoteStatusLabel(status: string): string {
  if (SPECIAL[status]) return SPECIAL[status];
  const spaced = status.replace(/_/g, ' ');
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

// The quote screens' status palette (Components board). Quote screens only: other
// screens keep statusToBadgeVariant. Cancelled stays gray (the theme has no zinc).
const QUOTE_BADGE: Record<string, BadgeVariant> = {
  draft: 'slate',
  sent: 'sky',
  booked: 'success',
  maybe: 'warning',
  presented: 'sky',
  revised: 'violet',
  accepted: 'accepted',
  declined: 'rose',
  expired: 'warning',
  cancelled: 'default',
  closed_by_application: 'teal',
  closed_short: 'orange',
};

export function quoteBadgeVariant(status: string): BadgeVariant {
  return QUOTE_BADGE[status] ?? 'default';
}
