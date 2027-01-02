/** What the order desk screens call today. */
export type CallRpc = (name: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: { message: string } | null }>;

export interface NewLine {
  productId: string;
  quantity: number;
  /** Left out: today's list price. */
  priceCents?: number;
}

export async function createOrder(rpc: CallRpc, orderId: string, customerId: string, lines: NewLine[]): Promise<void> {
  const { error } = await rpc('create_desk_order', {
    p_order_id: orderId,
    p_customer_id: customerId,
    p_lines: lines.map((l) => ({ product_id: l.productId, quantity: l.quantity, price_cents: l.priceCents })),
  });
  if (error) throw new Error(error.message);
}

export async function cancelOrder(rpc: CallRpc, orderId: string): Promise<void> {
  const { error } = await rpc('cancel_desk_order', { p_order_id: orderId });
  if (error) throw new Error(error.message);
}
