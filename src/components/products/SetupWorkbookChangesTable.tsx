import type { SetupPreview } from '../../lib/productSetupWorkbook';

export default function SetupWorkbookChangesTable({ rows }: { rows: SetupPreview['changes'] }) {
  return (
    <div className="max-h-64 overflow-auto">
      <table className="w-full text-left">
        <thead><tr className="text-secondary"><th className="font-medium">Product</th><th className="font-medium">Field</th><th className="font-medium">Now</th><th className="font-medium">New</th></tr></thead>
        <tbody>
          {rows.flatMap((row) => [
            ...row.display.map((d) => (
              <tr key={`${row.product_id}-${d.field}`}>
                <td>{row.product_name}</td><td>{d.field}</td><td>{d.before}</td>
                <td className="font-medium text-nav-dark">
                  {d.clearsLabelValue
                    ? <span className="text-amber-900">Will be cleared{d.field === 'max_label_rate' ? ' along with its unit' : ''}</span>
                    : d.after}
                </td>
              </tr>
            )),
            ...(row.quote_line ? [
              <tr key={`${row.product_id}-quote-line`} className="bg-amber-50">
                <td>{row.product_name}</td><td>New quote lines show</td>
                <td>{row.quote_line.before || '(blank)'}</td><td className="font-medium text-nav-dark">{row.quote_line.after || '(blank)'}</td>
              </tr>,
            ] : []),
          ])}
        </tbody>
      </table>
    </div>
  );
}
