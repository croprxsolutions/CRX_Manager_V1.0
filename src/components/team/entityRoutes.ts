import type { LinkedEntityType } from '../../types';

/** The page each Team Board record link opens. One map, so every link to a record goes to the same place. */
export const ENTITY_ROUTES: Record<LinkedEntityType, (id: string) => string> = {
  delivery: (id) => `/deliveries/${id}`,
  order: (id) => `/orders/${id}`,
  customer: (id) => `/customers/${id}`,
  job: (id) => `/jobs/${id}`,
  purchase_order: (id) => `/purchase-orders/${id}`,
  quote: (id) => `/quotes/${id}`,
  invoice: (id) => `/invoices/${id}`,
  product: (id) => `/products/${id}`,
};

export function isKnownEntityType(entityType: string): entityType is LinkedEntityType {
  return Object.prototype.hasOwnProperty.call(ENTITY_ROUTES, entityType);
}

/** The page a linked record opens, or null for a link type this app version does not know. */
export function entityRoute(entityType: string, entityId: string): string | null {
  return isKnownEntityType(entityType) ? ENTITY_ROUTES[entityType](entityId) : null;
}
