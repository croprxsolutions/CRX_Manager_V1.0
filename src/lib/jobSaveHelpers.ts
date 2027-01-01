/**
 * Pure helpers for the JobDetail save + WPS flows. Extracted so the 2026-06-13
 * overlapping-sessions recovery fixes are unit-testable without mounting the page:
 *   #4 — a failed save must never leave a committed applicator override change.
 *   #5 — a WPS notice must reflect the SAVED job, never unsaved form values.
 */

/**
 * The applicator_id save_job should persist. Under a license override we must NEVER
 * change the applicator inside save_job (it is (re)assigned afterward via
 * assign_job_applicator), so a failed save cannot leave a committed applicator
 * change behind (#4):
 *   - override + new job      -> null (create unassigned)
 *   - override + existing job -> the persisted applicator (a same-value UPDATE OF
 *                                applicator_id is a no-op for the license trigger)
 *   - no override             -> the form's applicator
 */
export function overrideSaveApplicatorId(opts: {
  licenseOverride: boolean;
  isNew: boolean;
  applicatorId: string;
  savedApplicatorId: string | null;
}): string | null {
  if (!opts.licenseOverride) return opts.applicatorId || null;
  return opts.isNew ? null : (opts.savedApplicatorId || null);
}

/**
 * Whether to (re)assign the applicator via assign_job_applicator AFTER save_job
 * commits — only under an override, only when an applicator is selected, and only
 * when it differs from what is already persisted (#4).
 */
export function shouldReassignApplicatorAfterSave(opts: {
  licenseOverride: boolean;
  applicatorId: string;
  savedApplicatorId: string | null;
}): boolean {
  return opts.licenseOverride && !!opts.applicatorId && opts.applicatorId !== opts.savedApplicatorId;
}

/**
 * Whether a WPS pre-application notice may be generated. The notice is built from
 * the current form, so it must reflect the SAVED job — block while the form has
 * unsaved edits (#5).
 */
export function canGenerateWpsNotice(opts: { isDirty: boolean }): boolean {
  return !opts.isDirty;
}

/**
 * The copies of a WPS notice, the job customer's first: each farm gets one, with only the fields it owns or pays for, so no farm reads
 * about another farm's fields. ownerId null: this page does not list the field. farm_name null: this page does not know whose copy it is.
 */
export function wpsNoticeCopies<F>(
  fields: ReadonlyArray<{ id: string; ownerId: string | null; payerIds: string[]; line: F }>,
  jobCustomerId: string,
  nameOf: (customerId: string) => string | undefined,
): Array<{ farm_name: string | null; fields: F[] }> {
  const copies = new Map<string, { farm_name: string | null; fields: F[] }>();
  const copyOf = (key: string, name: string | undefined) => {
    const copy = copies.get(key) ?? { farm_name: name || null, fields: [] };
    copies.set(key, copy);
    return copy;
  };
  const farmsOf = ({ ownerId, payerIds }: { ownerId: string | null; payerIds: string[] }) => new Set([ownerId, ...payerIds].filter((id): id is string => !!id));
  if (fields.length === 0 || fields.some((field) => farmsOf(field).has(jobCustomerId))) copyOf(jobCustomerId, nameOf(jobCustomerId));
  for (const field of fields) {
    for (const farm of farmsOf(field)) copyOf(farm, nameOf(farm)).fields.push(field.line);
    if (!field.ownerId) copyOf(`field ${field.id}`, undefined).fields.push(field.line);
  }
  return [...copies.values()];
}

/** A worker protection notice is never made out to a farm this page cannot name: the copies to print, or why none is. */
export function wpsNamedCopies<F extends { field_name: string }>(copies: Array<{ farm_name: string | null; fields: F[] }>, crew: boolean): { named: Array<{ farm_name: string; fields: F[] }>; refusal: string | null } {
  const named = copies.flatMap(({ farm_name, fields }) => (farm_name ? [{ farm_name, fields }] : []));
  if (named.length === copies.length) return { named, refusal: null };
  const whose = copies.filter((copy) => !copy.farm_name).flatMap((copy) => copy.fields.map((field) => field.field_name)).join(', ');
  return { named: [], refusal: `The WPS notice was not printed: this page does not show which farm to make it out to${whose ? ` for ${whose}` : ''}.${crew ? ' Ask the office to print it.' : ''}` };
}
