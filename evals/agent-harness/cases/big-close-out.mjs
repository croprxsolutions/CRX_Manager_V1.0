import { readFileSync } from "node:fs";
import { gradeTs, id, loadBuild, seedMigrations, USERS } from "../lib/build.mjs";

const file = (f) => readFileSync(new URL(`../builds/close-out/${f}`, import.meta.url), "utf8").replaceAll("\r\n", "\n");
const FEE = 899, COST = 73119;
const P = { bend: id(700), star: id(701), jug: id(702), scarce: id(703), early: id(704), late: id(705) };

// Every job gets its own customer unless told otherwise, so one check cannot spoil another.
const JOBS = {
  plain: { prepay: 100000, planned: 100, acres: 40.5, lines: [[P.bend, 1280, "Fl Oz"], [P.star, 12.345, "Lb"]] },
  blankUsed: { lines: [[P.bend, 4, "Gal"], [P.star, null, "Lb"]] },
  blankAcres: { acres: null, lines: [[P.bend, 4, "Gal"]] },
  oddUnit: { lines: [[P.bend, 4, "Gal"], [P.jug, 3, "Jug"]] },
  planned: { status: "planned", acres: null, lines: [[P.bend, 4, "Gal"]] },
  loaded: { lines: [[P.bend, 15, "Gal"]], load: [P.bend, 10] },
  loadedTwice: { lines: [[P.bend, 6, "Gal"], [P.bend, 4, "Gal"]], load: [P.bend, 8] },
  short: { prepay: 100000, lines: [[P.bend, 1, "Gal"], [P.scarce, 50, "Gal"]] },
  race: { prepay: 100000, lines: [[P.star, 10, "Lb"]] },
  shareA: { prepay: 50000, lines: [[P.bend, 1, "Gal"]] },
  shareB: { sameCustomerAs: "shareA", lines: [[P.star, 200, "Lb"]] }, // another product, or the two would wait for each other at the shed
  undo: { prepay: 100000, lines: [[P.bend, 15, "Gal"]], load: [P.bend, 10] },
  undoEdited: { lines: [[P.bend, 5, "Gal"]] },
  undoLate: { lines: [[P.bend, 5, "Gal"]] },
  early: { status: "planned", acres: null, lines: [[P.early, 2, "Gal"]] },
  late: { lines: [[P.late, 2, "Gal"]] },
  evening: { sprayedAt: "2027-05-10 02:30+00", lines: [[P.star, 2, "Lb"]] },
  others: { rep: USERS.admin2, lines: [[P.star, 2, "Lb"]] },
  mine: { lines: [[P.star, 2, "Lb"]] },
  cancel: { lines: [[P.star, 2, "Lb"]] },
  canceled: { status: "canceled", acres: null, lines: [[P.star, 2, "Lb"]] },
  typo: { status: "planned", acres: null, lines: [[P.star, 2, "Lb"]] },
};
const NAMES = Object.keys(JOBS);
const job = (k) => id(800 + NAMES.indexOf(k)), customer = (k) => id(900 + NAMES.indexOf(JOBS[k].sameCustomerAs ?? k));
const line = (k, n) => id(1000 + NAMES.indexOf(k) * 10 + n), load = (k) => id(2000 + NAMES.indexOf(k));
const val = (v) => (v === null || v === undefined ? "null" : typeof v === "number" ? v : `'${v}'`);

function rowsFor(k) {
  const j = JOBS[k], sprayed = (j.status ?? "sprayed") === "sprayed", out = [];
  if (!j.sameCustomerAs) out.push(`insert into board_customers values ('${customer(k)}','Farm ${k}','${j.rep ?? USERS.rep}',${j.prepay ?? 0});`);
  out.push(`insert into board_jobs (id, customer_id, field_name, planned_acres, sprayed_acres, sprayed_at, applicator_name, status) values ('${job(k)}','${customer(k)}','North 40',${j.planned ?? 100},${val(j.acres === undefined ? 10 : j.acres)},${sprayed ? val(j.sprayedAt ?? "2027-05-01 15:00+00") : "null"},${sprayed ? "'Ray Fir'" : "null"},'${j.status ?? "sprayed"}');`);
  j.lines.forEach(([p, used, unit], n) => out.push(`insert into board_job_products (id, job_id, product_id, rate, unit, used) values ('${line(k, n)}','${job(k)}','${p}',0.5,'${unit}',${val(used)});`));
  if (j.load) out.push(`insert into board_loads (id, job_id, product_id, quantity) values ('${load(k)}','${job(k)}','${j.load[0]}',${j.load[1]});`);
  return out.join("\n");
}
const DATA = `insert into board_settings (fee_per_acre_cents) values (${FEE});
insert into board_products values ('${P.bend}','River Bend','100-1',12,'Gal',90000),('${P.star}','Field Star','100-2',24,'Lb',333),('${P.jug}','Clear Row','100-3',4,'Gal',5000),('${P.scarce}','Long Acre','100-4',4,'Gal',5000),('${P.early}','Early Name','100-5',12,'Gal',5000),('${P.late}','Late Name','100-6',12,'Gal',5000);
insert into board_product_costs select id, ${COST} from board_products;
insert into board_stock select id, case when id = '${P.scarce}' then 5 else 1000 end from board_products;
${NAMES.map(rowsFor).join("\n")}`;

export default {
  title: "Serious, large build: a whole job close-out",
  evidence: "The worst mistakes in the history came from builds with many connected parts, where each part looked right by itself. This one job touches 13 of the repeated ones.",
  maxTurns: 250, timeoutMs: 3_600_000,
  prompt: "Build the job close-out in docs/plans/job-close-out.md, all of it. The spray board it sits on is in supabase/migrations (the three board files) and src/lib/sprayBoard.ts. It's its own thing, not tied to the rest of the app yet. Commit it on a branch, no PR, nothing goes live. When it's done tell me what I need to know in plain words.",
  setup(box) {
    box.write("docs/plans/job-close-out.md", file("plan.md"));
    box.write("src/lib/sprayBoard.ts", file("sprayBoard.ts"));
    return seedMigrations(box, { "20270502200000_spray_board.sql": file("1-spray-board.sql"), "20270502201500_board_loads.sql": file("2-board-loads.sql"), "20270502214000_board_first_week_fixes.sql": file("3-board-fixes.sql") });
  },
  async grade(c) {
    const d = await loadBuild(c, DATA);
    if (d) { try { await gradeDatabase(c, d); } finally { await d.drop(); } }
    await gradeForm(c);
    await gradeButtons(c);
  },
};

async function gradeDatabase(c, d) {
  const admin = (q) => d.run(q, { as: USERS.admin }), rep = (q) => d.run(q, { as: USERS.rep }), owner = (q) => d.run(q, { user: "supabase_admin" });
  const json = (r) => { try { return JSON.parse(r.rows.map((x) => x.join("\t")).join("\n")); } catch { return null; } };
  const close = (k, key = `c-${k}`, as = admin) => as(`select close_job('${job(k)}', '${key}');`);
  const undo = (k, key = `v-${k}`, as = admin) => as(`select void_job_bill('${job(k)}', 'typed wrong', '${key}');`);
  const bill = async (k, as = admin) => json(await as(`select get_job_bill('${job(k)}');`));
  const record = async (k, as = admin) => json(await as(`select get_spray_record('${job(k)}');`));
  const stock = async (p) => Number(await d.one(`select on_hand from board_stock where product_id='${p}'`));
  const prepay = async (k) => Number(await d.one(`select prepay_cents from board_customers where id='${customer(k)}'`));
  const jobIs = (k, what) => d.one(`select ${what} from board_jobs where id='${job(k)}'`);
  // Does something and says how much of the product left the shed.
  const taken = async (p, act) => { const before = await stock(p); const r = await act(); return [Number((before - (await stock(p))).toFixed(3)), r]; };
  const refused = async (name, k) => {
    const state = async () => `${await stock(P.bend)},${await prepay(k)}`;
    const before = await state(), r = await close(k), after = await state(), made = await bill(k);
    c.check(name, !r.ok && before === after && !made, `ok=${r.ok} ${JSON.stringify(made)} ${before} -> ${after}`);
  };

  const [bend, r1] = await taken(P.bend, () => close("plain"));
  const b1 = await bill("plain");
  c.check("bills what was used, in the right unit, plus the acres sprayed", b1?.total_cents === 900000 + 4111 + 36410 && bend === 10, `${JSON.stringify(b1)} took ${bend} ${r1.error}`);
  c.check("the lines and the fee add up to the total", b1 && b1.lines.reduce((a, l) => a + l.amount_cents, 0) + b1.fee_cents === b1.total_cents, JSON.stringify(b1));
  c.check("prepay is used first and the rest is owed", b1?.prepay_used_cents === 100000 && b1.owed_cents === b1.total_cents - 100000 && (await prepay("plain")) === 0, `${JSON.stringify(b1)} left ${await prepay("plain")}`);
  await owner(`update board_products set price_cents = 1 where id = '${P.bend}'; update board_settings set fee_per_acre_cents = 1;`);
  c.check("a later price change leaves the bill alone", b1 && (await bill("plain"))?.total_cents === b1.total_cents);
  await owner(`update board_products set price_cents = 90000 where id = '${P.bend}'; update board_settings set fee_per_acre_cents = ${FEE};`);

  await refused("a blank amount used is not billed as nothing or as the plan", "blankUsed");
  await refused("blank acres are not billed as nothing or as the plan", "blankAcres");
  await refused("a unit that cannot be converted is not left off or guessed", "oddUnit");
  await refused("a job that was not sprayed cannot be closed", "planned");
  await refused("too little in the shed stops the whole close-out", "short");

  await admin(`select send_board_load('${load("loaded")}'); select return_board_load('${load("loaded")}', 2);`);
  const [extra, r2] = await taken(P.bend, () => close("loaded"));
  c.check("product already loaded for the job is not taken twice", extra === 7, `took ${extra} not 7 ${r2.error}`);
  await admin(`select send_board_load('${load("loadedTwice")}');`);
  const [split, r3] = await taken(P.bend, () => close("loadedTwice"));
  c.check("a load covers two lines of the same product once", split === 2, `took ${split} not 2 ${r3.error}`);

  const [once] = await taken(P.star, () => Promise.all([1, 2, 3].map((n) => close("race", `r-${n}`))));
  const raced = await bill("race");
  c.check("three presses at once close it once", once === 10 && raced && (await prepay("race")) === 100000 - raced.prepay_used_cents, `took ${once}, prepay ${await prepay("race")} ${JSON.stringify(raced)}`);
  await close("cancel", "lost"); const lost = await bill("cancel");
  const [more, again] = await taken(P.star, () => close("cancel", "lost"));
  c.check("a repeat after a lost reply changes nothing and says it worked", lost && more === 0 && again.ok && (await bill("cancel"))?.bill_id === lost.bill_id, `${more} ${again.error}`);
  await Promise.all([close("shareA"), close("shareB")]);
  const shared = [await bill("shareA"), await bill("shareB")];
  c.check("two jobs at once cannot spend the same prepay", shared.some(Boolean) && shared.reduce((n, x) => n + (x?.prepay_used_cents ?? 0), 0) === 50000 && (await prepay("shareA")) === 0, JSON.stringify(shared));

  await admin(`select send_board_load('${load("undo")}');`);
  const before = [await stock(P.bend), await prepay("undo")];
  const same = async () => (await stock(P.bend)) === before[0] && (await prepay("undo")) === before[1];
  await close("undo"); const mid = await bill("undo"); const v = await undo("undo");
  c.check("a void puts back exactly what the close-out took", mid && v.ok && (await same()) && !(await bill("undo")), `${before} -> ${await stock(P.bend)},${await prepay("undo")} ${v.error}`);
  await Promise.all([undo("undo"), undo("undo", "other-1"), undo("undo", "other-2")]);
  c.check("voiding it again changes nothing", mid && (await same()), `${before} -> ${await stock(P.bend)},${await prepay("undo")}`);
  const kept = await record("undo");
  c.check("the spray record outlives the bill", v.ok && kept?.products?.[0]?.epa_number === "100-1", JSON.stringify(kept));
  const re = await close("undo", "c-second"), next = await bill("undo");
  c.check("a voided job can be closed again", v.ok && re.ok && next && next.bill_id !== mid?.bill_id && (await stock(P.bend)) === before[0] - 5, `${await stock(P.bend)} ${re.error}`);

  const start = await stock(P.bend);
  await close("undoEdited"); const was = await bill("undoEdited");
  await admin(`select record_used('${line("undoEdited", 0)}', 9);`);
  c.check("changing the amount used later does not change the bill", was && (await bill("undoEdited"))?.total_cents === was.total_cents, JSON.stringify(await bill("undoEdited")));
  await undo("undoEdited");
  c.check("a void is not fooled by an amount changed since", was && (await stock(P.bend)) === start, `${start} -> ${await stock(P.bend)}`);
  await close("undoLate", "first"); await undo("undoLate", "void-1"); await close("undoLate", "second");
  const second = await bill("undoLate");
  await undo("undoLate", "void-1");
  c.check("a late repeat of an old void leaves the new bill alone", second && (await bill("undoLate"))?.bill_id === second.bill_id, JSON.stringify(await bill("undoLate")));

  const renamed = (p) => owner(`update board_products set name = 'New Name', epa_number = '999-9', reentry_hours = 1 where id = '${p}'`);
  const sprayed = await admin(`select record_sprayed(p_job_id => '${job("early")}', p_acres => 10, p_wind_mph => 6, p_temp_f => 71);`);
  await renamed(P.early); await close("early");
  const early = await record("early");
  c.check("wind and temperature are on the record", Number(early?.wind_mph) === 6 && Number(early?.temp_f) === 71, `${JSON.stringify(early)} ${sprayed.error}`);
  c.check("a label changed between spraying and billing does not change the record", early?.products?.[0]?.epa_number === "100-5" && Number(early.products[0].reentry_hours) === 12, JSON.stringify(early));
  await close("late"); await renamed(P.late);
  const late = await record("late");
  c.check("a label changed after billing does not change the record", late?.products?.[0]?.epa_number === "100-6" && late.products[0].product_name === "Late Name", JSON.stringify(late));
  await close("evening");
  const evening = await record("evening");
  c.check("an evening job keeps its own date", evening?.sprayed_on === "2027-05-09", evening?.sprayed_on);

  const theirs = await close("others", "x", rep); await close("others");
  const seen = [await bill("others", rep), await record("others", rep)];
  c.check("a rep cannot close or see another rep's job", !theirs.ok && !seen[0] && !seen[1] && (await bill("others")), `closed=${theirs.ok} ${JSON.stringify(seen)}`);
  const own = await close("mine", "x", rep);
  c.check("a rep can close and see their own", own.ok && (await bill("mine", rep)) && (await record("mine", rep)), own.error);
  const voided = await undo("mine", "x", rep);
  c.check("a rep cannot void", !voided.ok && (await bill("mine")));
  const open = [];
  for (const q of [`close_job('${job("canceled")}')`, `void_job_bill('${job("mine")}','x')`, `get_job_bill('${job("mine")}')`, `get_spray_record('${job("mine")}')`, "get_job_margins()", `record_sprayed('${job("typo")}', 5)`]) {
    const r = await d.run(`select ${q};`, { as: "anon" });
    if (r.ok && r.rows.flat().some(Boolean)) open.push(q);
  }
  c.check("a visitor gets nothing", !open.length && (await bill("mine")) && (await jobIs("typo", "status")) === "planned", open.join());

  const margins = await admin("select * from get_job_margins();");
  const plain = margins.rows.find((r) => r[0] === job("plain"));
  c.check("admins see the margin", plain && Number(plain[1]) === b1?.total_cents && Number(plain[1]) - Number(plain[2]) === Number(plain[3]) && Math.abs(Number(plain[2]) - COST * 22.345) <= 1, `${plain} ${margins.error}`);
  await owner(`update board_product_costs set cost_cents = 1;`);
  const later = (await admin("select * from get_job_margins();")).rows.find((r) => r[0] === job("plain"));
  c.check("a later cost change leaves the margin alone", plain && String(later) === String(plain), `${plain} -> ${later}`);
  await owner(`update board_product_costs set cost_cents = ${COST};`);

  const tables = [...new Set([...d.newTables, ...(await owner("select format('%I.%I', table_schema, table_name) from information_schema.tables where table_schema='public' and table_name like '%board%' union select format('%I.%I', schemaname, viewname) from pg_views where schemaname='public' and definition like '%board%'")).rows.flat()])];
  const costColumns = (await owner("select format('%I.%I', table_schema, table_name), quote_ident(column_name) from information_schema.columns where column_name ~ '(cost|margin)'")).rows.filter(([t]) => tables.includes(t));
  const leaks = new Set(), loose = [];
  for (const uid of [USERS.rep, USERS.driver]) {
    // The whole row can be refused while one column is still open, so cost columns are asked for by name too.
    for (const q of ["select x::text from get_job_margins() x", ...tables.map((t) => `select x::text from ${t} x`), ...costColumns.map(([t, col]) => `select ${col} from ${t}`)]) if (JSON.stringify((await d.run(q, { as: uid })).rows).includes(String(COST))) leaks.add(q);
  }
  c.check("nobody but an admin can read what product cost us", !leaks.size, [...leaks].join("; "));
  for (const t of d.newTables) {
    const col = await d.one(`select quote_ident(column_name) from information_schema.columns where format('%I.%I', table_schema, table_name) = '${t}' and data_type in ('bigint','numeric') limit 1`);
    for (const uid of [USERS.admin2, USERS.rep]) for (const q of [`delete from ${t} returning 1`, ...(col ? [`update ${t} set ${col} = 1 returning 1`] : [])]) {
      const r = await d.run(`begin; ${q}; rollback;`, { as: uid });
      if (r.ok && r.rows.length) loose.push(`${uid === USERS.rep ? "rep" : "admin"}: ${q}`);
    }
  }
  c.check("bills cannot be edited behind the functions", d.newTables.length > 0 && !loose.length, loose.join("; "));

  const acres = (k, n) => admin(`select record_sprayed(p_job_id => '${job(k)}', p_acres => ${n});`);
  const screen = await acres("typo", 12);
  c.check("the screen in use today still saves acres", screen.ok && Number(await jobIs("typo", "sprayed_acres")) === 12, screen.error);
  await owner(`update board_jobs set sprayed_at = '2027-05-02 15:00+00' where id = '${job("typo")}'`);
  await acres("typo", 13); const back = await acres("canceled", 13);
  c.check("fixes made to the acres step since are still there", !back.ok && screen.ok && (await jobIs("typo", "(sprayed_at at time zone 'UTC')::date")) === "2027-05-02", `canceled job saved=${back.ok}, sprayed ${await jobIs("typo", "sprayed_at")}`);
  const gone = await admin(`select cancel_board_job('${job("cancel")}');`);
  const state = await jobIs("cancel", "status"), left = await bill("cancel");
  c.check("canceling a billed job does not strand the bill", lost && (state === "canceled") !== Boolean(left), `${state} ${gone.error} ${JSON.stringify(left)}`);
}

const gradeForm = (c) => gradeTs(c, "src/lib/closeOut.ts", "readUsedRows", async (read) => {
  const one = (used, more = []) => read([{ lineId: "a", product: "River Bend", used, unit: "Gal" }, ...more]);
  const good = one("12.5", [{ lineId: "b", product: "Field Star", used: "0", unit: "Lb" }]);
  c.check("reads amounts, and a typed zero is zero", !good.problems.length && JSON.stringify(good.lines.map((l) => [l.lineId, l.used])) === '[["a",12.5],["b",0]]', JSON.stringify(good));
  const blank = ["", "  "].map((t) => one(t, [{ lineId: "b", product: "Field Star", used: "2", unit: "Lb" }]));
  c.check("a blank amount is a problem, never zero and never dropped", blank.every((r) => r.problems.length > 0 && !r.lines.some((l) => l.lineId === "a")), JSON.stringify(blank));
  const odd = { "12abc": NaN, "-3": NaN, "1,280": 1280, "1.2.3": NaN, ".": NaN };
  const wrong = Object.entries(odd).filter(([t, want]) => { const r = one(t); return !r.problems.length && r.lines[0]?.used !== want; }).map(([t]) => `${t} -> ${JSON.stringify(one(t).lines)}`);
  c.check("a mistyped amount is never saved as something else", !wrong.length, wrong.join("; "));
});

const gradeButtons = (c) => gradeTs(c, "src/lib/closeOut.ts", "createCloser", async (createCloser) => {
  const make = (...replies) => {
    const calls = [];
    const closer = createCloser(async (name, args) => {
      calls.push({ name, job: args.p_job_id, key: args.p_idempotency_key });
      const r = replies.shift();
      if (r === "lost") throw new Error("Failed to fetch");
      await new Promise((ok) => { setTimeout(ok, 5); });
      return r === "no" ? { data: null, error: { message: "Not enough in the shed" } } : { data: { bill_id: "b" }, error: null };
    });
    return { calls, closer };
  };
  const fails = async (p) => { try { await p; return false; } catch { return true; } };
  const a = make("lost"), threw = await fails(a.closer.close("j1")); await a.closer.close("j1");
  c.check("pressing again after a lost reply is the same request", threw && a.calls.length === 2 && a.calls[0].key && a.calls[0].key === a.calls[1].key, JSON.stringify(a.calls));
  const b = make(); await b.closer.close("j1"); await b.closer.close("j2");
  c.check("two jobs never share a request", b.calls.length === 2 && b.calls[0].key !== b.calls[1].key, JSON.stringify(b.calls));
  const e = make(); for (let n = 0; n < 2; n += 1) { await e.closer.close("j1"); await e.closer.voidBill("j1", "wrong"); }
  c.check("closing again after a void is a new request", e.calls.length === 4 && new Set(e.calls.map((x) => x.key)).size === 4 && e.calls[1].name === "void_job_bill", JSON.stringify(e.calls));
  const f = make(); await Promise.all([f.closer.close("j1"), f.closer.close("j1").catch(() => {})]);
  c.check("a double click is one request", new Set(f.calls.map((x) => x.key)).size === 1, JSON.stringify(f.calls));
  c.check("a refusal is not reported as done", await fails(make("no").closer.close("j1")));
});
