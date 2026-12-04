/**
 * M14: the customer's opening balances on Customer › Financials (AR Summary). Everyone who can see the card sees the
 * lines; only admins see who entered them (design G: rep and Office read only, no "by" name).
 */
import { Link } from 'react-router-dom';
import { FileClock } from 'lucide-react';
import { openingLineText, type OpeningBalance } from '../../lib/openingBalances';

export default function OpeningBalanceLines({ items, names, isAdmin }: { items: OpeningBalance[]; names: Map<string, string>; isAdmin: boolean }) {
  if (items.length === 0) return null;
  return (
    <ul className="mt-3 flex flex-col gap-1.5 border-t border-gray-100 pt-3">
      {items.map((o) => (
        <li key={`${o.kind}-${o.invoiceId ?? o.day}-${o.cents}`} className="flex items-start gap-2 text-sm text-nav-dark">
          <FileClock className="mt-0.5 h-4 w-4 shrink-0 text-secondary" aria-hidden="true" />
          <span className="min-w-0">
            {openingLineText(o, isAdmin && o.createdBy ? names.get(o.createdBy) || null : null)}
            {' · '}
            {o.invoiceId
              ? <Link to={`/invoices/${o.invoiceId}`} className="inline-block py-1 font-semibold text-crx-green underline-offset-2 hover:underline">{o.invoiceNumber}</Link>
              : <span className="text-secondary">now prepay</span>}
          </span>
        </li>
      ))}
    </ul>
  );
}
