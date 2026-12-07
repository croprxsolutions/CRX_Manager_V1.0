import type { InputHTMLAttributes } from 'react';

interface MixerFieldProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'onChange' | 'className'> {
  label: string;
  value: string;
  onChange: (value: string) => void;
  /** Width of the label-and-field block, e.g. `w-40`; full width by default. */
  width?: string;
  numeric?: boolean;
}

/** One labelled tablet field: 44px tall, 16px text, decimal keypad for numbers. */
export default function MixerField({ label, value, onChange, width = 'w-full', numeric = false, ...props }: MixerFieldProps) {
  return (
    <label className={`block ${width} text-sm font-medium text-secondary`}>
      {label}
      <input
        {...props}
        inputMode={numeric ? 'decimal' : props.inputMode}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className={`mt-1 h-11 w-full rounded-lg border border-gray-300 bg-white px-3 text-base text-nav-dark placeholder:text-gray-500 focus:border-crx-green focus:outline-none focus:ring-2 focus:ring-crx-green/20 disabled:bg-gray-50 disabled:opacity-50 ${numeric ? 'tabular-nums' : ''}`}
      />
    </label>
  );
}
