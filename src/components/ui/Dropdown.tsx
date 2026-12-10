import { useEffect, useRef, type ReactNode } from 'react';
import {
  Select,
  Label,
  Button,
  SelectValue,
  Popover,
  ListBox,
  ListBoxItem,
  Text,
} from 'react-aria-components';
import { ChevronDown, Check } from 'lucide-react';

export interface DropdownOption {
  value: string;
  label: string;
  description?: string;
  disabled?: boolean;
}

interface DropdownProps {
  label?: string;
  'aria-label'?: string;
  value: string | null;
  onChange: (value: string) => void;
  options: DropdownOption[];
  placeholder?: string;
  helper?: ReactNode;
  error?: string;
  disabled?: boolean;
  /** Prefer the trigger when the containing Modal sets its opening focus. */
  modalAutoFocus?: boolean;
  size?: 'sm' | 'md';
  className?: string;
  /** Filter bars: the label sits inside the trigger as a muted prefix, the control sizes to its content, and there is no helper line. */
  inline?: boolean;
  /** Inline filter is narrowing the list: green-tinted like an active filter chip. */
  active?: boolean;
  /** Dense table cells: no reserved helper line under the trigger. */
  noHelperRow?: boolean;
  /** Shown before the value inside the trigger. */
  icon?: ReactNode;
  /** Shown in the trigger instead of the selected option's label (e.g. "Sort" while the default is picked). */
  valueLabel?: ReactNode;
}

// SelectValue renders valueLabel in place of the option's label when one is given.
const valueRenderer = (valueLabel: ReactNode) => (valueLabel === undefined ? undefined : () => valueLabel);
const triggerHeight = { sm: 'h-9', md: 'h-11 md:h-10' };

// The trigger's look per state, kept out of Dropdown for its complexity budget.
function triggerClass({ height, inline, error, active }: { height: string; inline: boolean; error: boolean; active: boolean }) {
  return `
      ${height} ${inline ? 'w-auto' : 'w-full'} flex items-center justify-between gap-2 px-3 text-sm
      border ${inline ? 'rounded-full md:rounded-lg' : 'rounded-lg'} text-left focus:outline-none focus-visible:ring-2
      disabled:opacity-50 disabled:bg-gray-50
      transition-colors duration-150
      ${error
        ? 'bg-white text-nav-dark border-red-600 focus-visible:ring-red-200 focus-visible:border-red-600 data-[pressed]:border-red-600'
        : active
          ? 'bg-crx-green-light text-crx-green font-medium border-crx-green focus-visible:ring-crx-green/20'
          : 'bg-white text-nav-dark border-gray-300 focus-visible:ring-crx-green/20 focus-visible:border-crx-green data-[pressed]:border-crx-green'}
    `;
}

export default function Dropdown({
  label,
  'aria-label': ariaLabel,
  value,
  onChange,
  options,
  placeholder = 'Select...',
  helper,
  error,
  disabled,
  modalAutoFocus,
  size = 'md',
  className = '',
  inline = false,
  active = false,
  noHelperRow = false,
  icon,
  valueLabel,
}: DropdownProps) {
  // RAC's Button drops aria-invalid (it only sets data-invalid on the Select root), so set it directly.
  const triggerRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (error) triggerRef.current?.setAttribute('aria-invalid', 'true');
    else triggerRef.current?.removeAttribute('aria-invalid');
  }, [error]);
  return (
    <Select
      selectedKey={value}
      onSelectionChange={(key) => {
        if (key !== null) onChange(String(key));
      }}
      placeholder={placeholder}
      isDisabled={disabled}
      isInvalid={!!error}
      aria-label={label ? undefined : ariaLabel}
      disabledKeys={options.filter((o) => o.disabled).map((o) => o.value)}
      className={`${inline ? 'w-auto' : 'w-full'} ${className}`}
    >
      {label && (
        <Label className={inline ? 'sr-only' : 'block text-sm font-medium text-secondary mb-1'}>{label}</Label>
      )}
      <Button
        ref={triggerRef}
        data-autofocus={modalAutoFocus || undefined}
        className={triggerClass({ height: triggerHeight[size], inline, error: !!error, active })}
      >
        {icon}
        {inline && label && <span className={active ? 'font-normal' : 'text-secondary'} aria-hidden="true">{label}</span>}
        <SelectValue className="truncate data-[placeholder]:text-gray-500">{valueRenderer(valueLabel)}</SelectValue>
        <ChevronDown className={`h-4 w-4 shrink-0 ${active ? '' : 'text-gray-500'}`} aria-hidden="true" />
      </Button>
      {!inline && !noHelperRow && (
        <div className="min-h-5 mt-1 text-xs">
          {error ? (
            <Text slot="errorMessage" className="text-red-600">{error}</Text>
          ) : (
            helper && <Text slot="description" className="text-gray-500">{helper}</Text>
          )}
        </div>
      )}
      <Popover className="min-w-(--trigger-width) bg-white rounded-xl border border-gray-200 shadow-lg p-1.5 outline-none">
        <ListBox className="outline-none max-h-72 overflow-auto scroll-thin scroll-shadows">
          {options.map((o) => (
            <ListBoxItem
              key={o.value}
              id={o.value}
              textValue={o.label}
              className="group flex items-center justify-between gap-3 px-2.5 py-3 md:py-2.5 rounded-md text-sm text-nav-dark cursor-pointer outline-none data-[hovered]:bg-crx-green-tint data-[focused]:bg-crx-green-tint data-[selected]:text-crx-green data-[selected]:font-medium data-[disabled]:opacity-50 data-[disabled]:cursor-not-allowed"
            >
              <span className="flex flex-col min-w-0">
                <Text slot="label" className="truncate">{o.label}</Text>
                {o.description && (
                  <Text slot="description" className="text-xs font-normal text-gray-500">{o.description}</Text>
                )}
              </span>
              <Check className="h-4 w-4 shrink-0 hidden group-data-[selected]:block" aria-hidden="true" />
            </ListBoxItem>
          ))}
        </ListBox>
      </Popover>
    </Select>
  );
}
