/**
 * The applicator sheet's Tank Mix / Chemicals table, for every format (applicatorSheetPdf.ts draws it).
 * React- and jsPDF-free: it returns the autoTable head, body and layout.
 */
import type { UserOptions } from 'jspdf-autotable';
import { fmtAppliedAmount, type ApplicatorSheetColumns, type ApplicatorSheetData } from './applicatorSheetData';
import { formatRatePerAcre } from './chemicalApplicationReportData';

export function mixTable(
  data: ApplicatorSheetData,
  theme: { enhanced: boolean; columns: ApplicatorSheetColumns },
): Pick<UserOptions, 'rowPageBreak' | 'columnStyles'> & { head: string[][]; body: string[][] } {
  // KI-195: the EPA number the job kept (regulatory, so always printed).
  const head: string[] = ['Product', 'EPA Reg. No.', 'Rate / Acre'];
  // Only a Custom layout can hide the total; the Original sheet always carries it (#3450).
  const showApplied = Boolean(data.filedPasses) || !theme.enhanced || theme.columns.total_applied;
  const savedTotalsOnly = !theme.enhanced && !data.filedPasses;
  // On the Original sheet the crew reads this before spraying: it is the whole job's amount, not one tank's.
  if (showApplied) head.push(savedTotalsOnly ? 'Job Total' : 'Total Applied');
  if (theme.enhanced && theme.columns.gl_lb) head.push('gal/lb Equiv.');
  if (theme.enhanced && theme.columns.rei) head.push('REI');
  if (theme.enhanced && theme.columns.phi) head.push('PHI');

  const body = data.products.map((p) => {
    const rate = p.rate_per_acre != null ? formatRatePerAcre(p.rate_per_acre, p.rate_unit) : '—';
    const row: string[] = [p.product_name, p.epa_registration?.trim() || '—', rate];
    if (showApplied) {
      // Label the total with its OWN measure unit (total_unit),
      // not the per-acre rate_unit — matches the in-page preview / loader worksheet.
      const applied = p.total_applied != null ? `${fmtAppliedAmount(p.total_applied)} ${p.total_unit || ''}`.trim() : '—';
      // The crew loads from the Original sheet, so it never prints a worked-out or zero total.
      row.push(savedTotalsOnly && !p.total_is_saved ? 'Not available' : applied);
    }
    if (theme.enhanced && theme.columns.gl_lb) row.push(p.total_gl_lb || '—');
    if (theme.enhanced && theme.columns.rei) row.push(p.rei_hours != null ? `${p.rei_hours} hr` : data.filedPasses ? 'See label' : '—');
    if (theme.enhanced && theme.columns.phi) row.push(p.phi_days != null ? `${p.phi_days} d` : data.filedPasses ? 'See label' : '—');
    return row;
  });

  return {
    head: [head],
    body,
    // Keep each total beside its unit: no wrap under a long product name, no row split across pages.
    ...(savedTotalsOnly ? {
      rowPageBreak: 'avoid' as const,
      columnStyles: { 1: { minCellWidth: 66 }, 2: { minCellWidth: 84 }, 3: { minCellWidth: 92 } },
    } : {}),
  };
}
