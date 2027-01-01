import { statSync } from 'node:fs';
import { relative } from 'node:path';
import { BaseSequencer, type TestSpecification } from 'vitest/node';

/**
 * Seconds each slow test file takes on a CI runner, normally the median of four CI
 * runs on 2026-12-25. Only used to share files out evenly, so rough numbers are fine and
 * a stale one costs balance, never a test. Everything else is estimated by size.
 */
const SLOW_FILE_SECONDS: Record<string, number> = {
  'src/pages/QuoteBuilder.test.tsx': 242,
  'src/pages/PaymentAllocation.test.tsx': 57,
  'src/pages/BrandVsGeneric.test.tsx': 46,
  'src/components/field-invoices/FieldInvoices.paging.test.tsx': 37,
  'src/pages/ApplicatorPhone.test.tsx': 37,
  'src/pages/ChecksAndNotifications.paging.test.tsx': 36,
  // Only on Dev, median of CI runs 53049797073 and 53095206938 (2026-12-31).
  'src/pages/JobDetail.completeDialog.test.tsx': 43,
  'src/pages/JobDetail.recipeTier.test.tsx': 32,
  'src/components/field-app/MixerCorrectionForm.test.tsx': 14,
  'src/pages/QuoteBuilder.acresPrefill.test.tsx': 28,
  'src/pages/InvoiceDetail.test.tsx': 27,
  'src/pages/Products.active-flow.test.tsx': 25,
  'src/pages/CustomerDetail.test.tsx': 22,
  'src/pages/PaymentAllocation.earlyPay.test.tsx': 21,
  'src/__tests__/idempotency-reset-order.test.ts': 21,
  'src/pages/Deliveries.paging.test.tsx': 20,
  'src/pages/MoneyScreens.paging.test.tsx': 19,
  'src/pages/ProductDetail.pricing-flow.test.tsx': 19,
  'src/routeBaseline.test.tsx': 18,
  'src/pages/Invoices.seasonWindow.test.tsx': 18,
  'src/pages/NewPurchaseOrder.leaveDuringSave.test.tsx': 17,
  'src/pages/NewOrder.duplicate2826.test.tsx': 16,
  'src/pages/FieldApplicationInvoice.test.tsx': 15,
  'src/pages/BlendTicketDetail.test.tsx': 14,
  'src/pages/MixerTablet.test.tsx': 14,
  'src/pages/SettingsPage.saving.test.tsx': 13,
  'src/pages/QuoteBuilder.saveNavigation.test.tsx': 12,
  'src/pages/InventoryPage.uncertainRetry.test.tsx': 12,
  'src/pages/PurchasingInventory.loadFailed.test.tsx': 12,
  'src/pages/PaymentHistory.returnedChecks.test.tsx': 12,
  'src/lib/rpcFixtureLiveDiff.test.ts': 12,
  // With fastSheetProtection, measured in CI runs 51751549288 and 51757364150.
  'src/lib/productSetupWorkbook.test.ts': 11,
  'src/lib/rateReviewWorkbook.test.ts': 13,
  'src/pages/DeliveryDetail.completion.test.tsx': 11,
  'src/pages/InvoiceDetail.priceMismatch.test.tsx': 11,
  'src/components/quotes/AddCropProgramDialog.test.tsx': 11,
  'src/pages/OrderDetail.priceMismatch.test.tsx': 11,
  'src/pages/JobDetail.billingHazard.test.tsx': 11,
  'src/pages/Customers.filters.test.tsx': 11,
  'src/pages/Products.exports.test.tsx': 11,
  'src/pages/NewOrder.priceMismatch.test.tsx': 10,
  'src/pages/NewPurchaseOrder.test.tsx': 10,
  'src/components/purchase-orders/BulkPOImport.test.tsx': 10,
  'src/pages/JobDetail.recordBinding.test.tsx': 10,
  'src/pages/InvoiceDetail.paymentRecovery.test.tsx': 10,
};

/**
 * Splits test files between CI shards by how long they take. Vitest's own split
 * only evens out the number of files, which left one shard minutes behind the rest.
 * Every shard computes the same full split, so each file lands in exactly one.
 */
export default class BalancedSequencer extends BaseSequencer {
  private path(spec: TestSpecification): string {
    return relative(this.ctx.config.root, spec.moduleId).replaceAll('\\', '/');
  }

  private seconds(spec: TestSpecification): number {
    const path = this.path(spec);
    return SLOW_FILE_SECONDS[path] ?? 2 + (statSync(spec.moduleId).size / 1024) * (path.endsWith('x') ? 0.12 : 0.014);
  }

  // A file that runs in parts is listed once per part, each under its own project.
  private slowestFirst(files: TestSpecification[]) {
    const parts = new Map<string, number>();
    for (const spec of files) parts.set(spec.moduleId, (parts.get(spec.moduleId) ?? 0) + 1);
    return files
      .map((spec) => ({
        spec,
        key: `${this.path(spec)} ${spec.project.name}`,
        seconds: this.seconds(spec) / parts.get(spec.moduleId)!,
      }))
      .sort((a, b) => b.seconds - a.seconds || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  }

  override async shard(files: TestSpecification[]): Promise<TestSpecification[]> {
    const { shard } = this.ctx.config;
    if (!shard) return files;
    const shards = Array.from({ length: shard.count }, () => ({ seconds: 0, files: [] as TestSpecification[] }));
    for (const { spec, seconds } of this.slowestFirst(files)) {
      const lightest = shards.reduce((best, next) => (next.seconds < best.seconds ? next : best));
      lightest.files.push(spec);
      lightest.seconds += seconds;
    }
    return shards[shard.index - 1].files;
  }

  // In a shard, start the slowest files first so none is left running alone at the end.
  override async sort(files: TestSpecification[]): Promise<TestSpecification[]> {
    return this.ctx.config.shard ? this.slowestFirst(files).map(({ spec }) => spec) : super.sort(files);
  }
}
