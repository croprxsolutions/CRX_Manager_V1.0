import { describe, expect, it } from 'vitest';
import { postTargetsKey, buildInvoicePostTargets, describeInvoicePostScope, groupVersionsFromRows } from './invoiceBatchPosting';

describe('buildInvoicePostTargets', () => {
  it('routes standalone invoices through post_invoice', () => {
    expect(buildInvoicePostTargets([
      { id: 'inv-1', invoice_number: 'INV-1', invoice_group_id: null },
    ])).toEqual([
      expect.objectContaining({
        key: 'invoice:inv-1',
        operation: 'post_invoice',
        invoiceId: 'inv-1',
        selectedIds: ['inv-1'],
      }),
    ]);
  });

  it('deduplicates selected split siblings into one atomic group action', () => {
    const targets = buildInvoicePostTargets([
      { id: 'inv-1', invoice_number: 'INV-1', invoice_group_id: 'group-1' },
      { id: 'inv-2', invoice_number: 'INV-2', invoice_group_id: 'group-1' },
      { id: 'inv-3', invoice_number: 'INV-3', invoice_group_id: null },
    ]);

    expect(targets).toHaveLength(2);
    expect(targets[0]).toEqual(expect.objectContaining({
      key: 'group:group-1',
      operation: 'post_invoice_group',
      invoiceGroupId: 'group-1',
      selectedIds: ['inv-1', 'inv-2'],
      label: 'Split group (INV-1, INV-2)',
    }));
    expect(targets[1]).toEqual(expect.objectContaining({
      operation: 'post_invoice',
      invoiceId: 'inv-3',
    }));
  });

  it('uses the group RPC even when only one visible group member is selected', () => {
    const [target] = buildInvoicePostTargets([
      { id: 'inv-1', invoice_number: 'INV-1', invoice_group_id: 'group-1' },
    ]);

    expect(target.operation).toBe('post_invoice_group');
    expect(target.invoiceId).toBeUndefined();
    expect(target.invoiceGroupId).toBe('group-1');
  });

  it('explicitly discloses that a selected split invoice posts the full server group', () => {
    const confirmation = describeInvoicePostScope([
      { id: 'inv-1', invoice_number: 'INV-1', invoice_group_id: 'group-1' },
    ]);

    expect(confirmation.message).toContain('every invoice in that split posts together');
    expect(confirmation.message).toContain('even ones your filters hide');
    expect(confirmation.message).toContain('If one changed since you opened this list, none of its split posts');
    expect(confirmation.message).toContain('The other invoices still post.');
    expect(confirmation.confirmLabel).toBe('Post 1 invoice');
  });

  it('a plain selection keeps a short body that does not repeat the title question', () => {
    const confirmation = describeInvoicePostScope([
      { id: 'inv-1', invoice_number: 'INV-1', invoice_group_id: null },
      { id: 'inv-2', invoice_number: 'INV-2', invoice_group_id: null },
    ]);
    expect(confirmation).toEqual({ message: 'Posting locks them into AR.', confirmLabel: 'Post 2 invoices', count: 2 });
  });

  it('counts every loaded member of a split: one ticked member of a 3-invoice split posts 3', () => {
    const loaded = [
      { id: 'a', invoice_number: 'INV-A', invoice_group_id: 'g' },
      { id: 'b', invoice_number: 'INV-B', invoice_group_id: 'g' },
      { id: 'c', invoice_number: 'INV-C', invoice_group_id: 'g' },
      { id: 'd', invoice_number: 'INV-D', invoice_group_id: null },
    ];
    const one = describeInvoicePostScope([loaded[0]], loaded);
    expect(one.count).toBe(3);
    expect(one.confirmLabel).toBe('Post 3 invoices');
    // Two ticked members of the same split still post 3; a plain invoice adds 1.
    expect(describeInvoicePostScope([loaded[0], loaded[1]], loaded).count).toBe(3);
    expect(describeInvoicePostScope([loaded[0], loaded[3]], loaded)).toMatchObject({ count: 4, confirmLabel: 'Post 4 invoices' });
  });
});

describe('versions posting binds (Goal 3, migration 20261022022000)', () => {
  it('a standalone target carries the version its row was loaded with', () => {
    const [target] = buildInvoicePostTargets([
      { id: 'inv-1', invoice_number: 'INV-1', invoice_group_id: null, invoice_post_version: 'v1:a' },
    ]);
    expect(target.loadedVersions).toEqual({ 'inv-1': 'v1:a' });
  });

  it('a group target carries every loaded member, selected or not, and skips deleted rows', () => {
    const loaded = [
      { id: 'inv-1', invoice_number: 'INV-1', invoice_group_id: 'group-1', invoice_post_version: 'v1:a' },
      { id: 'inv-2', invoice_number: 'INV-2', invoice_group_id: 'group-1', invoice_post_version: 'v1:b' },
      { id: 'inv-3', invoice_number: 'INV-3', invoice_group_id: 'group-1', invoice_post_version: 'v1:c', deleted_at: '2026-10-01T00:00:00Z' },
      { id: 'inv-4', invoice_number: 'INV-4', invoice_group_id: 'group-2', invoice_post_version: 'v1:d' },
    ];
    const [target] = buildInvoicePostTargets([loaded[0]], loaded);
    expect(target.loadedVersions).toEqual({ 'inv-1': 'v1:a', 'inv-2': 'v1:b' });
    expect(target.selectedIds).toEqual(['inv-1']);
  });

  it('only rows the screen loaded count, so a member added later is left for the server to refuse', () => {
    expect(groupVersionsFromRows('group-1', [
      { id: 'inv-1', invoice_group_id: 'group-1', invoice_post_version: 'v1:a' },
    ])).toEqual({ 'inv-1': 'v1:a' });
  });
});

describe('postTargetsKey: whether the confirm still describes what would post', () => {
  const row = (n: number, version: string, group: string | null = null) => ({ id: `inv-${n}`, invoice_number: `INV-${n}`, invoice_group_id: group, invoice_post_version: version });

  it('is the same for the same invoices in any order, and changes with a version, a pick or a split member', () => {
    const rows = [row(1, 'v1:a'), row(2, 'v1:b', 'g'), row(3, 'v1:c', 'g')];
    const key = postTargetsKey([rows[0], rows[1]], rows);
    expect(postTargetsKey([rows[1], rows[0]], [...rows].reverse())).toBe(key);
    expect(postTargetsKey([rows[0]], rows)).not.toBe(key);
    expect(postTargetsKey([rows[0], rows[1]], [rows[0], rows[1]])).not.toBe(key);
    expect(postTargetsKey([rows[0], rows[1]], [rows[0], rows[1], row(3, 'v1:changed', 'g')])).not.toBe(key);
  });
});
