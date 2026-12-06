// Where opening a notification takes the reader, by the notice's related record type.
// Team notes live on the board behind a query param, not a /:id route (mirrors NotificationsPanel).
const DETAIL_ROUTES: Record<string, string> = {
  quote: '/quotes',
  order: '/orders',
  delivery: '/deliveries',
  purchase_order: '/purchase-orders',
  invoice: '/invoices',
  job: '/jobs',
  product: '/products',
  customer: '/customers',
  blend_ticket: '/blend-tickets',
};

// #2735: these screens have only a list page (no /:id route), so a notice opens the list
// rather than an address the app does not serve.
const LIST_ONLY_ROUTES: Record<string, string> = {
  payment: '/payments',
  return: '/returns',
  commission: '/commission-payments',
};

/** The in-app address a notification opens, or null when it links to nothing the app can show. */
export function notificationRoute(type: string | null | undefined, id: string | null | undefined): string | null {
  if (!type || !id) return null;
  if (type === 'team_note') return `/team-board?note=${id}`;
  if (Object.prototype.hasOwnProperty.call(LIST_ONLY_ROUTES, type)) return LIST_ONLY_ROUTES[type];
  if (Object.prototype.hasOwnProperty.call(DETAIL_ROUTES, type)) return `${DETAIL_ROUTES[type]}/${id}`;
  return null;
}
