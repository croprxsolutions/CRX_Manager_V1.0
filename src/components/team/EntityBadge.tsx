import { Link } from 'react-router-dom';
import { Truck, ShoppingCart, Users, Briefcase, Package, FileText, Receipt } from 'lucide-react';
import type { LinkedEntityType } from '../../types';
import { ENTITY_ROUTES, isKnownEntityType } from './entityRoutes';

interface EntityBadgeProps {
  entityType: LinkedEntityType;
  entityId: string;
  label?: string;
}

const entityConfig: Record<LinkedEntityType, {
  icon: typeof Truck;
  bg: string;
  text: string;
  displayName: string;
}> = {
  delivery: {
    icon: Truck,
    bg: 'bg-blue-100',
    text: 'text-blue-700',
    displayName: 'Delivery',
  },
  order: {
    icon: ShoppingCart,
    bg: 'bg-green-100',
    text: 'text-green-700',
    displayName: 'Order',
  },
  customer: {
    icon: Users,
    bg: 'bg-purple-100',
    text: 'text-purple-700',
    displayName: 'Customer',
  },
  job: {
    icon: Briefcase,
    bg: 'bg-amber-100',
    text: 'text-amber-700',
    displayName: 'Job',
  },
  purchase_order: {
    icon: Package,
    bg: 'bg-teal-100',
    text: 'text-teal-700',
    displayName: 'Purchase Order',
  },
  quote: {
    icon: FileText,
    bg: 'bg-indigo-100',
    text: 'text-indigo-700',
    displayName: 'Quote',
  },
  invoice: {
    icon: Receipt,
    bg: 'bg-green-100',
    text: 'text-green-700',
    displayName: 'Invoice',
  },
  product: {
    icon: Package,
    bg: 'bg-rose-100',
    text: 'text-rose-700',
    displayName: 'Product',
  },
};

export default function EntityBadge({ entityType, entityId, label }: EntityBadgeProps) {
  const config = isKnownEntityType(entityType) ? entityConfig[entityType] : null;
  if (!config) {
    // An unknown link type has no page to open: show it as plain text instead of breaking the card.
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium bg-gray-100 text-gray-700">
        <span className="truncate max-w-[10rem]">{label || String(entityType).replace(/_/g, ' ')}</span>
      </span>
    );
  }
  const Icon = config.icon;

  return (
    <Link
      to={ENTITY_ROUTES[entityType](entityId)}
      onClick={(e) => e.stopPropagation()}
      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium ${config.bg} ${config.text} hover:opacity-80 transition-opacity`}
    >
      <Icon className="w-3 h-3 shrink-0" />
      <span className="truncate max-w-[10rem]">{label || config.displayName}</span>
    </Link>
  );
}
