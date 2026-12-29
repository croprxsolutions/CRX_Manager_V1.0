import { formatCents } from '../../lib/money';
import { possiblePriceDate, possiblePricesByQuote, priceWords, type PossibleQuotePrice } from '../../lib/quotePriceMismatch';

/**
 * Every price the customer could have, under its quote, on the sale note and the report's cards. Below 768 px a quote
 * with several prices has its number on its own line.
 */
export default function PossibleQuotePrices({ prices, className = '' }: { prices: PossibleQuotePrice[]; className?: string }) {
  return (
    <ul className={`flex flex-wrap gap-x-7 gap-y-0.5 tabular-nums ${className}`}>
      {possiblePricesByQuote(prices).map((q) => (
        <li key={q.quoteId} className={`flex gap-x-1.5 ${q.prices.length > 1 ? 'flex-col md:flex-row' : ''}`}>
          <span className="shrink-0 font-semibold text-nav-dark">{q.quoteNumber}:</span>{' '}
          <span className="min-w-0">
            {q.prices.map((p, i) => (
              <span key={i} className="flex flex-wrap gap-x-2">
                <span className="font-semibold text-nav-dark">{formatCents(p.price_cents)}</span>{' '}
                <span>{possiblePriceDate(p)}, {priceWords(p)}</span>{' '}
              </span>
            ))}
          </span>
        </li>
      ))}
    </ul>
  );
}
