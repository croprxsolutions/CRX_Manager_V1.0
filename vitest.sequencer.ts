import { statSync } from 'node:fs';
import { relative } from 'node:path';
import { BaseSequencer, type TestSpecification } from 'vitest/node';

/**
 * Seconds each slow test file takes on a CI runner, measured from CI logs on
 * 2026-12-24. Only used to share files out evenly, so rough numbers are fine and
 * a stale one costs balance, never a test. Everything else is estimated by size.
 */
const SLOW_FILE_SECONDS: Record<string, number> = {
  'src/pages/QuoteBuilder.test.tsx': 230,
  'src/lib/productSetupWorkbook.test.ts': 86,
  'src/lib/rateReviewWorkbook.test.ts': 71,
  'src/pages/PaymentAllocation.test.tsx': 58,
  'src/components/field-invoices/FieldInvoices.paging.test.tsx': 49,
  'src/pages/ChecksAndNotifications.paging.test.tsx': 41,
  'src/pages/BrandVsGeneric.test.tsx': 38,
  'src/pages/QuoteBuilder.acresPrefill.test.tsx': 35,
  'src/pages/ApplicatorPhone.test.tsx': 34,
  'src/pages/InvoiceDetail.test.tsx': 31,
  'src/pages/CustomerDetail.test.tsx': 27,
  'src/pages/Products.active-flow.test.tsx': 25,
  'src/__tests__/idempotency-reset-order.test.ts': 25,
  'src/pages/PaymentAllocation.earlyPay.test.tsx': 23,
  'src/pages/Deliveries.paging.test.tsx': 23,
  'src/routeBaseline.test.tsx': 21,
  'src/pages/ProductDetail.pricing-flow.test.tsx': 20,
  'src/pages/FieldApplicationInvoice.test.tsx': 19,
  'src/pages/BlendTicketDetail.test.tsx': 19,
  'src/pages/MoneyScreens.paging.test.tsx': 18,
  'src/pages/MixerTablet.test.tsx': 16,
  'src/pages/Invoices.seasonWindow.test.tsx': 16,
  'src/pages/InventoryPage.uncertainRetry.test.tsx': 16,
  'src/pages/SettingsPage.saving.test.tsx': 16,
  'src/pages/NewOrder.duplicate2826.test.tsx': 15,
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

  private slowestFirst(files: TestSpecification[]): TestSpecification[] {
    return files
      .map((spec) => ({ spec, path: this.path(spec), seconds: this.seconds(spec) }))
      .sort((a, b) => b.seconds - a.seconds || (a.path < b.path ? -1 : 1))
      .map(({ spec }) => spec);
  }

  override async shard(files: TestSpecification[]): Promise<TestSpecification[]> {
    const { shard } = this.ctx.config;
    if (!shard) return files;
    const shards = Array.from({ length: shard.count }, () => ({ seconds: 0, files: [] as TestSpecification[] }));
    for (const spec of this.slowestFirst(files)) {
      const lightest = shards.reduce((best, next) => (next.seconds < best.seconds ? next : best));
      lightest.files.push(spec);
      lightest.seconds += this.seconds(spec);
    }
    return shards[shard.index - 1].files;
  }

  // In a shard, start the slowest files first so none is left running alone at the end.
  override async sort(files: TestSpecification[]): Promise<TestSpecification[]> {
    return this.ctx.config.shard ? this.slowestFirst(files) : super.sort(files);
  }
}
