import type { BadgeVariant } from '../components/ui/Badge';

// Plain-English label for a quote status. Values stay unchanged; only display differs.
export type QuoteLevels = { quote_sections?: { confidence: string | null }[] };

// Keep the database status for all actions. Only a saved Firm section earns the Booked label.
export function quoteDisplayStatus(status: string, sections?: { confidence?: string | null }[]): string {
  if (status !== 'sent') return status;
  if (sections?.some((s) => s.confidence === 'firm')) return 'booked';
  return sections?.some((s) => s.confidence === 'maybe') ? 'maybe' : 'presented';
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
