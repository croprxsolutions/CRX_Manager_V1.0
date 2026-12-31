// Who the office may name on a pass the crew never logged: a late ticket can belong to someone who has left since, so
// former applicators and ground crew are offered too, marked and last (save_field_work_pass takes them from the office).
import { supabaseUntyped } from '../../lib/db';

/** `detail` tells people of one name apart and marks who is no longer active. */
export interface PassPerson { id: string; name: string; detail: string | null }
export interface PassPeople { applicators: PassPerson[]; crew: PassPerson[] }

interface Row { id: string; name: string; active: boolean; tells: string | null }

/** Active people first. `tells` shows only beside a shared name; two still alike are numbered, as on the crew's form. */
function listed(rows: Row[], always: boolean): PassPerson[] {
  const people = [...rows].sort((a, b) => Number(b.active) - Number(a.active)).map(({ id, name, active, tells }) => ({
    id, name,
    detail: [(always || rows.filter((r) => r.name === name).length > 1) && tells, !active && 'no longer active'].filter(Boolean).join(' · ') || null,
  }));
  return people.map((person) => {
    const alike = people.filter((p) => p.name === person.name && p.detail === person.detail);
    return alike.length < 2 ? person : { ...person, detail: [person.detail, `${alike.indexOf(person) + 1} of ${alike.length}`].filter(Boolean).join(' · ') };
  });
}

export async function loadPassPeople(): Promise<PassPeople> {
  const [staff, licenses, members] = await Promise.all([
    supabaseUntyped.from('profile_public_view').select('id, full_name, is_active').eq('role', 'applicator').order('full_name').order('id'),
    supabaseUntyped.from('applicator_licenses').select('profile_id, license_number').eq('is_active', true).order('id'),
    supabaseUntyped.from('ground_crew_members').select('id, name, is_active, ground_crews(name, is_active)').order('name').order('id'),
  ]);
  const failed = staff.error ?? licenses.error ?? members.error;
  if (failed) throw failed;
  const license = new Map(((licenses.data ?? []) as { profile_id: string; license_number: string | null }[]).map((row) => [row.profile_id, row.license_number]));
  return {
    applicators: listed(((staff.data ?? []) as { id: string; full_name: string | null; is_active: boolean }[]).map((row) => ({
      id: row.id, name: row.full_name?.trim() || 'No name', active: row.is_active, tells: license.get(row.id) ? `license ${license.get(row.id)}` : null,
    })), false),
    crew: listed(((members.data ?? []) as unknown as { id: string; name: string; is_active: boolean; ground_crews: { name: string; is_active: boolean } | null }[]).map((row) => ({
      id: row.id, name: row.name.trim(), active: row.is_active && row.ground_crews?.is_active === true, tells: row.ground_crews?.name ?? null,
    })), true),
  };
}
