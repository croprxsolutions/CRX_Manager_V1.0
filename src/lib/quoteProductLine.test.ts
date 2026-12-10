import { describe, expect, it } from 'vitest';
import type { Product } from '../types';
import { assignQuoteProduct } from './quoteProductLine';

const product: Product = {
  id: 'new-product', product_name: 'Liquid test product', is_active: true,
  sku: null, category: null, use_timings: [], vendor: null, manufacturer: null,
  container_size: null, container_unit: null, container_type: null,
  epa_registration: null, is_rup: false, signal_word: null, rei_hours: null, phi_days: null,
  product_form: 'liquid', inventory_unit: 'Gal', unit_size: '2.5 Gal',
  current_cost: 4, tier1_price: 10, tier2_price: 0, tier3_price: null, pricing_version: 1,
  tier1_price_per_acre: null, tier2_price_per_acre: null, tier3_price_per_acre: null,
  suggested_rate: '32 fl oz', rate_per_acre: 32, rate_unit: 'fl oz',
  max_label_rate: null, max_label_rate_unit: null,
  notes: 'Legacy note', quoting_notes: ' Quote note ', internal_notes: 'Staff only',
  created_at: '', updated_at: '',
};

describe('hand picker field mapping (proof 4)', () => {
  // Expectations come from QuoteBuilder.assignProduct, before its recalculation or picker logic.
  it('snapshots the hand mapping for a new line', () => {
    const { product: assigned, ...mapped } = assignQuoteProduct({
      _key: 'blank', product_id: '', actual_rate: null, acres: null, sort_order: 1, total_price: 0,
    }, product, 2);
    expect(assigned).toBe(product);
    expect(mapped).toMatchInlineSnapshot(`
      {
        "_key": "blank",
        "acres": null,
        "actual_rate": 32,
        "current_cost": 4,
        "notes": "Quote note",
        "price_override": null,
        "price_per_unit": 0,
        "price_unit": "Gal",
        "product_id": "new-product",
        "rate_unit": "fl oz",
        "sort_order": 1,
        "suggested_rate": "32 fl oz",
        "total_price": 0,
        "unit_size": "Gal",
      }
    `);
  });

  it('snapshots the hand mapping for a product swap on a saved line', () => {
    const saved = {
      _key: 'existing', id: 'saved-row', product_id: 'old-product', product, sort_order: 3,
      notes: 'Old note', actual_rate: 12, rate_unit: 'oz', acres: 40, acres_source: 'typed',
      acres_confirmed: true, price_override: 21, current_cost: 8, calc_mode: 'units_direct', total_units_needed: 15,
    };
    const seed: Product = {
      ...product, id: 'seed', product_form: 'seed', inventory_unit: 'Lb', rate_per_acre: null,
      current_cost: null, quoting_notes: ' ', notes: ' Seed note ', suggested_rate: '',
    };
    const { product: assigned, ...mapped } = assignQuoteProduct(saved, seed, 3);
    expect(assigned).toBe(seed);
    expect(mapped).toMatchInlineSnapshot(`
      {
        "_key": "existing",
        "acres": 40,
        "acres_confirmed": true,
        "acres_source": "typed",
        "actual_rate": 12,
        "calc_mode": "units_direct",
        "current_cost": 0,
        "id": "saved-row",
        "notes": "Seed note",
        "price_override": null,
        "price_per_unit": 10,
        "price_unit": "Lb",
        "product_id": "seed",
        "rate_unit": "Lb",
        "sort_order": 3,
        "suggested_rate": null,
        "total_units_needed": 15,
        "unit_size": "Lb",
      }
    `);
    expect(saved.price_override).toBe(21);
  });
});
