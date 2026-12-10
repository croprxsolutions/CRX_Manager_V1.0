import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { buildInMemoryQuery, SERVER_ROW_CAP } from '../test-utils/inMemoryQuery';
import Compliance from './Compliance';

const { from, toast } = vi.hoisted(() => ({ from: vi.fn(), toast: vi.fn() }));

vi.mock('../lib/db', () => ({ supabase: { from }, supabaseUntyped: { from } }));
vi.mock('../lib/sentry', () => ({ Sentry: { captureException: vi.fn() } }));
vi.mock('../lib/activityLogger', () => ({ logActivity: vi.fn() }));
vi.mock('../components/ui/Toast', () => ({ useToast: () => ({ toast }) }));
vi.mock('../components/deliveries/DeliveriesMissingBrands', () => ({ default: () => null }));
vi.mock('../contexts/AuthContext', () => ({
  useAuth: () => ({ profile: { role: 'sales_rep', is_active: true } }),
}));

const product = (product_name: string, is_rup: boolean | null, epa_registration: string | null, is_active = true) => ({
  id: product_name, product_name, is_rup, epa_registration, is_active, sku: null, vendor: null, manufacturer: null, signal_word: null,
});

const products = [
  product('Both flags', true, '1-2-ABC'),
  product('Marked on product', true, null, false),
  product('Reviewed as general use', false, '1-9'),
  product('Unreviewed registration', false, '1-8'),
  product('No matching registration', false, '1-0'),
  ...Array.from({ length: SERVER_ROW_CAP }, (_, i) => product(`Unmarked product ${i}`, false, null)),
  product('Marked through registration', null, ' 1 - 2 - abc '),
];

const registrations = [
  ...Array.from({ length: SERVER_ROW_CAP }, (_, i) => ({ epa_registration: `0-${i}`, rup_status: 'yes' })),
  { epa_registration: '1-2-ABC', rup_status: 'yes' },
  { epa_registration: '1-8', rup_status: 'unknown' },
  { epa_registration: '1-9', rup_status: 'no' },
];

let registrationReadFailed: boolean;

beforeEach(() => {
  registrationReadFailed = false;
  from.mockImplementation((table: string) => {
    if (table === 'products') return buildInMemoryQuery(products);
    if (table !== 'epa_registrations') return buildInMemoryQuery([]);
    const query = buildInMemoryQuery(registrations);
    if (registrationReadFailed) {
      const failure = Promise.resolve({ data: null, error: { message: 'Read failed' } });
      query.then = failure.then.bind(failure);
    }
    return query;
  });
});

function openRupProducts() {
  fireEvent.click(screen.getByRole('button', { name: 'RUP Products' }));
}

it('includes either RUP flag across both paged reads and shows a product with both flags once', async () => {
  render(<MemoryRouter><Compliance /></MemoryRouter>);
  openRupProducts();

  expect(await screen.findByText('Marked through registration')).toBeInTheDocument();
  expect(screen.getByText('Marked on product')).toBeInTheDocument();
  expect(screen.getAllByText('Both flags')).toHaveLength(1);
  expect(screen.queryByText('Reviewed as general use')).not.toBeInTheDocument();
  expect(screen.queryByText('Unreviewed registration')).not.toBeInTheDocument();
  expect(screen.queryByText('No matching registration')).not.toBeInTheDocument();
});

it('shows a load error instead of a partial or outdated list when EPA registrations cannot be read', async () => {
  render(<MemoryRouter><Compliance /></MemoryRouter>);
  openRupProducts();
  await screen.findByText('Marked through registration');

  fireEvent.click(screen.getByRole('button', { name: 'Applicator Licenses' }));
  registrationReadFailed = true;
  openRupProducts();

  expect(await screen.findByRole('alert')).toHaveTextContent('This list could not be loaded');
  expect(screen.queryByText('Marked through registration')).not.toBeInTheDocument();
  expect(screen.queryByText('Marked on product')).not.toBeInTheDocument();
});
