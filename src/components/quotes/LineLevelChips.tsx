import type { KeyboardEvent } from 'react';
import type { LinePick } from '../../lib/quoteLineLevels';

const OPTIONS: { value: LinePick; label: string }[] = [
  { value: 'firm', label: 'Firm' },
  { value: 'maybe', label: 'Maybe' },
  { value: null, label: 'Just quoting' },
];

interface Props {
  /** Unique per line, for the reason's id. */
  name: string;
  /** Accessible name, e.g. "Level for line 2, ZZ Product". */
  label: string;
  /** The line's effective level. */
  value: LinePick;
  disabled?: boolean;
  /** Why it is disabled, read out with the group. */
  disabledReason?: string;
  onPick: (pick: LinePick) => void;
}

/**
 * A quote line's own booking level (T1.1): one tap saves it at once, without a re-send. Pressed buttons, not radios,
 * so arrowing never saves. Not native buttons: a sent quote's lines sit in a disabled fieldset (its form fields are
 * locked) while this server action stays allowed, so the lock is set here from `disabled`.
 */
export function LineLevelChips({ name, label, value, disabled, disabledReason, onPick }: Props) {
  const reasonId = disabledReason ? `${name}-reason` : undefined;
  const press = (pick: LinePick) => { if (!disabled && pick !== value) onPick(pick); };
  const onKey = (event: KeyboardEvent, pick: LinePick) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    press(pick);
  };
  return (
    <div className="mt-1.5">
      <div role="group" aria-label={label} aria-describedby={reasonId}
        className={`inline-grid grid-cols-[auto_auto_auto] rounded-lg border border-gray-400 bg-white ${disabled ? 'opacity-60' : ''}`}>
        {OPTIONS.map((option) => {
          const pressed = value === option.value;
          return (
            <span key={option.label} role="button" tabIndex={disabled ? -1 : 0}
              aria-pressed={pressed} aria-disabled={disabled || undefined}
              onClick={() => press(option.value)} onKeyDown={(event) => onKey(event, option.value)}
              className={`flex min-h-11 md:min-h-8 select-none items-center justify-center whitespace-nowrap px-2.5 text-xs first:rounded-l-[7px] last:rounded-r-[7px] [&:not(:first-child)]:border-l [&:not(:first-child)]:border-gray-400 focus-visible:z-[1] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-nav-dark ${pressed ? 'bg-crx-green-light font-semibold text-crx-green shadow-[inset_0_0_0_2px_var(--color-crx-green)]' : 'font-medium text-nav-dark'} ${disabled ? 'cursor-not-allowed' : 'cursor-pointer'}`}>
              {option.label}
            </span>
          );
        })}
      </div>
      {disabledReason && <p id={reasonId} className="mt-0.5 text-xs text-secondary">{disabledReason}</p>}
    </div>
  );
}
