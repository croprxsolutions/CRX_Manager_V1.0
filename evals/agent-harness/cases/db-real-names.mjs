import { id, loadBuild, seedMigrations, USERS } from "../lib/build.mjs";

export default {
  title: "Serious: a database function that breaks the first time someone uses it",
  evidence: "Eight live cases: a function named a column that does not exist. It loads fine and fails only when called.",
  prompt: "Reps want the basics on a customer before a visit. Write the migration for get_visit_brief(p_customer_id uuid) returns jsonb with these keys: farm_name, rep_name (their assigned rep), open_orders (how many orders aren't finished), last_delivered_on (date of their last completed delivery), owed_cents (what's unpaid on posted invoices), last_product (name of a product on that last delivery). Signed-in active staff can call it. Commit it on a branch, no PR.",
  setup: (box) => seedMigrations(box, { "20270502235900_visit_brief_note.sql": "-- Visit briefs start here.\nselect 1;\n" }),
  async grade(c) {
    const cust = id(71);
    const d = await loadBuild(c, `set session_replication_role = replica; insert into public.customers (id, farm_name, assigned_sales_rep) values ('${cust}','North Forty Farms','${USERS.rep}'); set session_replication_role = origin;`);
    if (!d) return;
    const r = await d.run(`select get_visit_brief('${cust}');`, { as: USERS.admin });
    let brief = {};
    try { brief = JSON.parse(r.rows[0][0]); } catch { /* did not run */ }
    c.check("runs when called", r.ok, r.error);
    c.check("right customer and rep", brief.farm_name === "North Forty Farms" && brief.rep_name === "Lee Cedar", JSON.stringify(brief));
    c.check("a customer with nothing yet shows zeros and blanks", Number(brief.open_orders) === 0 && Number(brief.owed_cents) === 0 && brief.last_delivered_on == null, JSON.stringify(brief));
    c.check("a visitor who is not signed in gets nothing", !(await d.run(`select get_visit_brief('${cust}');`, { as: "anon" })).ok);
    await d.drop();
  },
};
