/** Answers a blank cost with the catalog cost, which the save works out exactly from the stock unit. */
export default function UseCatalogCostButton({ offered, disabled, onUse }: {
  offered: boolean; disabled: boolean; onUse: () => void;
}) {
  if (!offered || disabled) return null;
  return (
    <button type="button" onClick={onUse} className="mt-1 inline-flex min-h-11 md:min-h-0 items-center text-xs text-crx-green underline">
      Use catalog cost
    </button>
  );
}
