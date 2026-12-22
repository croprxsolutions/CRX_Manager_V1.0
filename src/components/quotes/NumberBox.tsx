import { useState, type ComponentProps } from 'react';

/**
 * A number box that keeps what is typed while it has focus (the repo's draft-text pattern, as invoices/PriceInput).
 * Showing the settled number after each key rewrote the text under the rep: 0.09 became $9 and 1.9999 became 29
 * (Mason's QA, 2026-12-16). Every change passes the WHOLE text; leaving the box shows the settled number. A number
 * changed from outside (Reset, a new customer) replaces the typed text at once. Give it a `key` per product, so typed
 * text never moves to another product. Return false from `onText` to refuse the key: the box goes back to what it showed.
 * `clearOnBadInput`: half a number ("2e") passes '' to `onText` instead of keeping the last good number, for a box
 * where silently keeping the old number is worse than a blank, invalid one (Bulk PO Import quantity).
 */
export default function NumberBox({ value, onText, onBlur, clearOnBadInput = false, ...rest }: Omit<ComponentProps<'input'>, 'type' | 'value' | 'onChange'> & {
  value: number | string;
  onText: (text: string) => void | false;
  clearOnBadInput?: boolean;
}) {
  const [draft, setDraft] = useState<{ text: string; justTyped: boolean } | null>(null);
  const [seen, setSeen] = useState(value);
  // A change that comes with the typing is its own result; any later one is from outside.
  if (draft?.justTyped) {
    setDraft({ ...draft, justTyped: false });
    setSeen(value);
  } else if (!Object.is(value, seen)) {
    setDraft(null);
    setSeen(value);
  }

  return (
    <input
      {...rest}
      type="number"
      value={draft ? draft.text : value}
      onChange={(e) => {
        setDraft({ text: e.target.value, justTyped: true });
        // Half a number ("1e", "-") reads as blank: keep the last good one instead of clearing it.
        const bad = e.target.validity.badInput;
        if ((!bad || clearOnBadInput) && onText(bad ? '' : e.target.value) === false) setDraft(draft);
      }}
      onBlur={(e) => { setDraft(null); onBlur?.(e); }}
    />
  );
}
