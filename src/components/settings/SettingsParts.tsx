// The Settings page's building blocks: a part with its own Save, and one row in it.
import type { ReactNode } from 'react';
import { Save } from 'lucide-react';
import Button from '../ui/Button';

export function SaveButton({ dirty, saving, onClick, label }: {
  dirty: boolean;
  saving: boolean;
  onClick: () => void;
  label: string;
}) {
  return (
    <Button
      size="sm"
      variant={dirty ? 'primary' : 'secondary'}
      icon={<Save className="w-4 h-4" />}
      onClick={onClick}
      disabled={!dirty}
      loading={saving}
    >
      {label}
    </Button>
  );
}

export function UnsavedChip({ show }: { show: boolean }) {
  if (!show) return null;
  return (
    <span className="ml-2 inline-block rounded-full bg-amber-100 px-2 py-0.5 align-middle font-sans text-xs font-semibold text-amber-800">
      Unsaved
    </span>
  );
}

export function SubPart({ title, help, dirty, saveButton, children }: {
  title: string;
  help?: ReactNode;
  dirty: boolean;
  saveButton: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="border-t border-gray-200">
      <div className="flex flex-wrap items-start justify-between gap-2 px-4 pt-3 pb-1">
        <div className="min-w-0 flex-1 basis-64">
          <h3 className="font-heading text-lg font-semibold text-nav-dark">
            {title}
            <UnsavedChip show={dirty} />
          </h3>
          {help && <p className="mt-0.5 text-[13px] text-secondary">{help}</p>}
        </div>
        {saveButton}
      </div>
      {children}
    </section>
  );
}

/** Label on the left (about 220px), field beside it; the label stacks above the field on phones. */
export function Row({ label, htmlFor, children }: { label: string; htmlFor?: string; children: ReactNode }) {
  const labelClass = 'text-sm font-semibold text-nav-dark sm:w-[220px] sm:shrink-0';
  return (
    <div className="flex flex-col gap-1.5 border-b border-gray-100 px-4 py-2 last:border-b-0 sm:flex-row sm:items-center sm:gap-4">
      {htmlFor ? (
        <label htmlFor={htmlFor} className={labelClass}>{label}</label>
      ) : (
        <span className={labelClass}>{label}</span>
      )}
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-4 gap-y-1.5 text-sm">{children}</div>
    </div>
  );
}
