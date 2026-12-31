/** Every column of `products_crew`, the product fields field work uses (migration 20270504190000). */
export const PRODUCT_CREW_COLUMNS = 'id, product_name, sku, category, manufacturer, container_size, unit_size, container_unit, container_type, inventory_unit, product_form, packaging_variant, return_policy, is_full_tote_only, is_active, product_family_id, epa_registration, is_rup, signal_word, rei_hours, phi_days, rei_not_applicable, phi_not_applicable, max_label_rate, max_label_rate_unit, rate_per_acre, rate_unit, suggested_rate' as const;

export type ProductLine = { product_id?: string | null; product?: { product_name?: string | null } | null };

/** A line whose product the read did not return, or returned without a name: nobody can check, load or sign for it. */
export const isUnnamedProductLine = (line: ProductLine): boolean => !!line.product_id && !line.product?.product_name?.trim();
