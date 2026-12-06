import { MapPin, Phone, User } from 'lucide-react';
import { phoneDialHref } from '../../lib/phoneDial';

/** The customer fields crew may read through `customers_crew` (see the crew-customer-columns migration). */
export interface CrewCustomerContactInfo {
  contact_name?: string | null;
  phone?: string | null;
  shipping_address?: string | null;
}

/** Who to call and where the farm ships to. Blank fields are left out; nothing at all renders nothing. */
export default function CrewCustomerContact({ customer }: { customer: CrewCustomerContactInfo | null | undefined }) {
  const contact = customer?.contact_name?.trim();
  const phone = customer?.phone?.trim();
  const address = customer?.shipping_address?.trim();
  if (!contact && !phone && !address) return null;
  return (
    <div className="mt-1.5 space-y-1 text-sm text-nav-dark">
      {contact && (
        <p className="flex items-start gap-1.5 break-words">
          <User className="mt-0.5 h-4 w-4 shrink-0 text-secondary" aria-hidden="true" />
          <span><span className="sr-only">Contact: </span>{contact}</span>
        </p>
      )}
      {phone && (
        <p className="flex items-start gap-1.5">
          <Phone className="mt-0.5 h-4 w-4 shrink-0 text-secondary" aria-hidden="true" />
          <a href={phoneDialHref(phone)} className="text-crx-green hover:underline"><span className="sr-only">Phone: </span>{phone}</a>
        </p>
      )}
      {address && (
        <p className="flex items-start gap-1.5 break-words whitespace-pre-line">
          <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-secondary" aria-hidden="true" />
          <span><span className="sr-only">Ships to: </span>{address}</span>
        </p>
      )}
    </div>
  );
}
