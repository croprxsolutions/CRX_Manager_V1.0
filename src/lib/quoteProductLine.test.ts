import { readFileSync } from 'node:fs';
import ts from 'typescript';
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
  it('matches hand-entered fields on a new line with a stated zero tier price', () => {
    const { product: assigned, ...mapped } = assignQuoteProduct({
      _key: 'blank', product_id: '', actual_rate: null, acres: null, sort_order: 1, total_price: 0,
    }, product, 2);
    expect(assigned).toBe(product);
    expect(mapped).toEqual({
      _key: 'blank', acres: null, actual_rate: 32, current_cost: 4, notes: 'Quote note',
      price_override: null, price_per_unit: 0, price_unit: 'Gal', product_id: 'new-product',
      rate_unit: 'fl oz', sort_order: 1, suggested_rate: '32 fl oz', total_price: 0, unit_size: 'Gal',
    });
  });

  it('matches the hand picker when swapping a seed product onto a saved line', () => {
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
    expect(mapped).toEqual({
      _key: 'existing', acres: 40, acres_confirmed: true, acres_source: 'typed', actual_rate: 12,
      calc_mode: 'units_direct', current_cost: 0, id: 'saved-row', notes: 'Seed note',
      price_override: null, price_per_unit: 10, price_unit: 'Lb', product_id: 'seed',
      rate_unit: 'Lb', sort_order: 3, suggested_rate: null, total_units_needed: 15, unit_size: 'Lb',
    });
    expect(saved.price_override).toBe(21);
  });

  it('uses an each product’s stock spelling and keeps its explicit zero rate', () => {
    const each: Product = { ...product, id: 'each', product_form: 'each', inventory_unit: 'eA', rate_per_acre: 0 };
    expect(assignQuoteProduct({ actual_rate: 12 }, each, 1)).toEqual({
      actual_rate: 0, product_id: 'each', product: each, notes: 'Quote note', price_per_unit: 10,
      price_override: null, current_cost: 4, suggested_rate: '32 fl oz', rate_unit: 'eA',
      unit_size: 'eA', price_unit: 'eA',
    });
  });
});

function parse(file: string) {
  return ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
}

function find<T extends ts.Node>(root: ts.Node, test: (node: ts.Node) => node is T): T {
  const walk = (node: ts.Node): T | undefined => test(node) ? node : ts.forEachChild(node, walk);
  const found = walk(root);
  if (!found) throw new Error(`Expected matching declaration in ${root.getSourceFile().fileName}`);
  return found;
}

function variable(root: ts.Node, name: string) {
  const declaration = find(root, (node): node is ts.VariableDeclaration =>
    ts.isVariableDeclaration(node) && node.name.getText() === name);
  if (!declaration.initializer) throw new Error(`Expected initializer for ${name}`);
  return declaration.initializer;
}

function functionBody(source: ts.SourceFile, name: string) {
  return find(source, (node): node is ts.FunctionDeclaration => ts.isFunctionDeclaration(node) && node.name?.text === name);
}

function returnedObject(root: ts.Node) {
  const result = find(root, (node): node is ts.ReturnStatement => ts.isReturnStatement(node)).expression;
  if (!result || !ts.isObjectLiteralExpression(result)) throw new Error('Expected a returned object literal');
  return result;
}

function fields(object: ts.Expression) {
  if (!ts.isObjectLiteralExpression(object)) throw new Error('Expected a field object literal');
  const printer = ts.createPrinter({ removeComments: true });
  return Object.fromEntries(object.properties.map((property) => {
    if (ts.isSpreadAssignment(property)) return ['...', property.expression.getText()];
    if (ts.isShorthandPropertyAssignment(property)) return [property.name.text, property.name.text];
    if (!ts.isPropertyAssignment(property)) throw new Error('Expected a plain field assignment');
    const value = ts.isAsExpression(property.initializer) ? property.initializer.expression : property.initializer;
    return [property.name.getText(), printer.printNode(ts.EmitHint.Expression, value, object.getSourceFile()).replace(/\s+/g, ' ')];
  }));
}

// Phase B replaces these source-parse tests when assignProduct uses assignQuoteProduct.
it('keeps assignQuoteProduct’s field block equal to QuoteBuilder.assignProduct until Phase B', () => {
  const page = parse('src/pages/QuoteBuilder.tsx');
  const hand = variable(page, 'assignProduct');
  const { acres_confirmed, acres_prefill, ...handFields } = fields(variable(hand, 'updated'));
  expect(acres_confirmed).toBe('undefined');
  expect(acres_prefill).toContain('product_changed');
  expect(handFields.price_per_unit).toBe('pricePerUnit');
  expect(variable(hand, 'pricePerUnit').getText()).toBe('getTierPrice(product, tier)');
  const tier = find(variable(page, 'getTierPrice'), (node): node is ts.ReturnStatement => ts.isReturnStatement(node));
  expect(tier.expression?.getText()).toBe('getQuoteTierPrice(product, tierNum)');
  const shared = functionBody(parse('src/lib/quoteProductLine.ts'), 'assignQuoteProduct');
  expect(fields(returnedObject(shared))).toEqual({ ...handFields, price_per_unit: 'getQuoteTierPrice(product, tier)' });
});

it('starts buildLine with the same defaults as QuoteBuilder.makeEmptyItem', () => {
  const hand = fields(returnedObject(functionBody(parse('src/pages/QuoteBuilder.tsx'), 'makeEmptyItem')));
  const builder = functionBody(parse('src/lib/quoteProgramImport.ts'), 'buildLine');
  // Keys are assigned later when the passes are appended.
  expect({ _key: 'nextKey()', ...fields(variable(builder, 'empty')) }).toEqual(hand);
});
