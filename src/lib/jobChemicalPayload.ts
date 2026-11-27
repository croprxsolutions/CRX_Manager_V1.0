import {
  FIELD_SOURCED_FROM_DB_READY,
  isJobChemicalNonBillable,
  type JobStockPathRead,
} from './jobSourcedFrom';
import { centsTimesQuantity } from './money';

export interface JobChemicalPayloadSource {
  product_id: string;
  quantity: string;
  unit: string;
  rate_per_acre: string;
  rate_unit: string;
  cost_per_unit_cents: string;
  price_per_unit_cents: string;
  diluent_rate: string;
  rei_hours: string;
  phi_days: string;
  warehouse: string;
  vendor: string;
  customer_supplied: boolean;
  source_vendor_id?: string | null;
  /** F06: which field the operator typed ('rate' | 'qty'); undefined = unknown. */
  driver?: 'rate' | 'qty';
}

export function calculateJobChemicalTotals(
  rows: JobChemicalPayloadSource[],
  featureReady: boolean,
  stockPath: JobStockPathRead,
): { totalCostCents: number; totalPriceCents: number } {
  return rows.reduce((totals, row) => {
    const isNonBillable = isJobChemicalNonBillable(
      featureReady,
      stockPath,
      row.customer_supplied,
      row.source_vendor_id,
    );
    return {
      totalCostCents: totals.totalCostCents + (isNonBillable
        ? 0
        : centsTimesQuantity(parseInt(row.cost_per_unit_cents) || 0, row.quantity)),
      totalPriceCents: totals.totalPriceCents + (isNonBillable
        ? 0
        : centsTimesQuantity(parseInt(row.price_per_unit_cents) || 0, row.quantity)),
    };
  }, { totalCostCents: 0, totalPriceCents: 0 });
}

function customerSuppliedForPayload(row: JobChemicalPayloadSource, includeSourceVendor: boolean): boolean {
  return row.customer_supplied || (includeSourceVendor && Boolean(row.source_vendor_id));
}

export function buildJobChemicalsPayload(
  rows: JobChemicalPayloadSource[],
  includeSourceVendor = FIELD_SOURCED_FROM_DB_READY,
) {
  return rows.map((row, index) => {
    const parsedRatePerAcre = Number.parseFloat(row.rate_per_acre);
    const customerSupplied = customerSuppliedForPayload(row, includeSourceVendor);
    return {
    product_id: row.product_id,
    quantity: parseFloat(row.quantity) || 0,
    unit: row.unit || null,
    rate_per_acre: Number.isFinite(parsedRatePerAcre) ? parsedRatePerAcre : null,
    rate_unit: row.rate_unit || null,
    cost_per_unit_cents: parseInt(row.cost_per_unit_cents) || 0,
    price_per_unit_cents: parseInt(row.price_per_unit_cents) || 0,
    diluent_rate: row.diluent_rate || null,
    rei_hours: row.rei_hours === '' ? null : row.rei_hours ?? null,
    phi_days: row.phi_days === '' ? null : row.phi_days ?? null,
    warehouse: row.warehouse || null,
    vendor: row.vendor || null,
    customer_supplied: customerSupplied || false,
    sort_order: index,
    // F06 (2026-09-03): persisted to job_chemicals.driver so a RELOADED line knows which
    // side to hold when the acreage changes. Only the two values the calculator produces
    // are sent; anything else is null (unknown), which the server stores as NULL and the
    // client leaves exactly as saved. save_job refuses any other string
    // (CHEM_DRIVER_INVALID), so this narrowing is what keeps a stale tab from being refused.
    driver: row.driver === 'rate' || row.driver === 'qty' ? row.driver : null,
    ...(includeSourceVendor ? { source_vendor_id: customerSupplied ? row.source_vendor_id || null : null } : {}),
    };
  });
}
