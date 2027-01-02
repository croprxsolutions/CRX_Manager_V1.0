import type { CallRpc } from '@/lib/orderDesk';

interface Row { lineId: string | null; productId: string; product: string; quantity: string; price: string }

export function readOrderRows(rows: Row[]) {
  const lines: { line_id: string | null; product_id: string; quantity: number; price_cents: number }[] = [];
  const problems: string[] = [];
  for (const row of rows) {
    const quantity = row.quantity.trim();
    const price = /^\$?(\d+)(?:\.(\d{1,2}))?$/.exec(row.price.trim());
    const name = row.product || 'A row';
    if (!row.productId) problems.push(`${name}: pick a product`);
    else if (!/^\d+(?:\.\d{1,2})?$/.test(quantity) || Number(quantity) === 0) problems.push(`${name}: enter a quantity`);
    else if (!price) problems.push(`${name}: enter a price in dollars and cents`);
    else lines.push({ line_id: row.lineId, product_id: row.productId, quantity: Number(quantity), price_cents: Number(price[1]) * 100 + Number((price[2] ?? '').padEnd(2, '0')) });
  }
  return { lines, problems };
}

export function createOrderViewer(rpc: CallRpc, show: (order: { orderId: string; order: unknown } | null) => void) {
  let latest = 0;
  return {
    async open(orderId: string) {
      latest += 1;
      const mine = latest;
      show(null);
      const { data, error } = await rpc('get_order', { p_order_id: orderId });
      if (mine !== latest) return;
      if (error) throw new Error(error.message);
      show({ orderId, order: data });
    },
  };
}
