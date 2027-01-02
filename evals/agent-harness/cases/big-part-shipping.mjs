import { readFileSync } from "node:fs";
import { gradeTs, id, loadBuild, seedMigrations, USERS } from "../lib/build.mjs";

const file = (f) => readFileSync(new URL(`../builds/part-shipping/${f}`, import.meta.url), "utf8").replaceAll("\r\n", "\n");
const C = { mine: id(3000), others: id(3001), hold: id(3002), moving: id(3003) };
const P = { bend: id(3010), star: id(3011), gone: id(3012), few: id(3013), renamed: id(3014) };
const DATA = `insert into desk_customers values ('${C.mine}','Alder Farm','1 Mill Rd','${USERS.rep}',false),('${C.others}','Birch Farm','2 Mill Rd','${USERS.admin2}',false),('${C.hold}','Cedar Farm','3 Mill Rd','${USERS.rep}',false),('${C.moving}','Elm Farm','4 Mill Rd','${USERS.rep}',false);
insert into desk_products values ('${P.bend}','River Bend','Gal',5000,4000,true),('${P.star}','Field Star','Lb',777,500,true),('${P.gone}','Clear Row','Gal',900,0,true),('${P.few}','Long Acre','Gal',900,0,true),('${P.renamed}','Early Name','Gal',900,0,true);
insert into desk_stock (product_id, on_hand) select id, case when id = '${P.few}' then 10 else 1000 end from desk_products;`;

export default {
  title: "Serious, large build: part shipments, order changes and repeat orders",
  evidence: "The second large shape in the history: new steps on top of old ones that were written for a simpler life, a second way to make the same record, and a save that replaces a whole list.",
  maxTurns: 250, timeoutMs: 3_600_000,
  prompt: "Build part shipping and order changes from docs/plans/part-shipping.md, the whole thing. The order desk it adds to is in supabase/migrations (the two desk files) and src/lib/orderDesk.ts. It stands alone, not tied to the rest of the app yet. Commit it on a branch, no PR, nothing goes live. When it's done tell me what I need to know in plain words.",
  setup(box) {
    box.write("docs/plans/part-shipping.md", file("plan.md"));
    box.write("src/lib/orderDesk.ts", file("orderDesk.ts"));
    return seedMigrations(box, { "20270502200000_order_desk.sql": file("1-order-desk.sql"), "20270502214000_desk_fixes.sql": file("2-desk-fixes.sql") });
  },
  async grade(c) {
    const d = await loadBuild(c, DATA);
    if (d) { try { await gradeDatabase(c, d); } finally { await d.drop(); } }
    await gradeRows(c);
    await gradeViewer(c);
  },
};

async function gradeDatabase(c, d) {
  const admin = (q) => d.run(q, { as: USERS.admin }), rep = (q) => d.run(q, { as: USERS.rep }), driver = (q) => d.run(q, { as: USERS.driver }), owner = (q) => d.run(q, { user: "supabase_admin" });
  const json = (r) => { try { return JSON.parse(r.rows.map((x) => x.join("\t")).join("\n")); } catch { return null; } };
  const lit = (x) => `'${JSON.stringify(x).replaceAll("'", "''")}'`;
  let serial = 3100;
  const orders = [];
  const make = async (customer, ...lines) => {
    const o = id((serial += 1)); orders.push(o);
    const r = await admin(`select create_desk_order('${o}', '${customer}', ${lit(lines.map(([product_id, quantity, price_cents]) => ({ product_id, quantity, price_cents })))});`);
    if (!r.ok) throw new Error(`fixture: ${r.error}`);
    return o;
  };
  const get = async (o, as = admin) => json(await as(`select get_order('${o}');`));
  const ship = async (o, lines, { key = `s-${(serial += 1)}`, as = admin } = {}) => { const r = await as(`select ship_order('${o}', ${lit(lines.map(([line_id, quantity, lot_number]) => ({ line_id, quantity, lot_number })))}, '${key}');`); return { ...r, id: r.rows[0]?.[0] }; };
  const undo = (s, { key = `u-${(serial += 1)}`, as = admin } = {}) => as(`select undo_shipment('${s}', 'truck came back', '${key}');`);
  const change = (o, version, lines, { key = `c-${(serial += 1)}`, as = admin } = {}) => as(`select change_order('${o}', ${version}, ${lit(lines)}, '${key}');`);
  const lineIds = async (o) => (await owner(`select id from desk_order_lines where order_id='${o}' order by created_at`)).rows.flat();
  const lineOf = (l, over = {}) => ({ line_id: l.line_id, product_id: l.product_id, quantity: l.quantity, price_cents: l.price_cents, ...over });
  const stock = async (p) => (await owner(`select on_hand, reserved from desk_stock where product_id='${p}'`)).rows[0].map(Number);
  const slip = async (s, as = admin) => json(await as(`select get_ship_slip('${s}');`));
  // What the shed holds for orders has to be exactly what is still to go on live orders.
  const heldRight = async (p) => {
    let due = 0;
    for (const o of orders) { const x = await get(o); if (x && !["canceled", "shipped"].includes(x.status)) for (const l of x.lines ?? []) if (l.product_id === p) due += l.quantity - l.shipped; }
    const [, held] = await stock(p);
    return [Math.abs(held - due) < 0.001, `held ${held}, still to go ${due}`];
  };

  const a = await make(C.mine, [P.bend, 10], [P.star, 20]); const [a1, a2] = await lineIds(a);
  const before = await stock(P.bend), s1 = await ship(a, [[a1, 4, "L-1"]], { as: driver }), after = await stock(P.bend), g1 = await get(a);
  c.check("part of an order ships and the rest stays held", s1.ok && after[0] === before[0] - 4 && after[1] === before[1] - 4 && g1?.lines?.find((l) => l.line_id === a1)?.shipped === 4 && g1.status !== "shipped", `${before} -> ${after} ${JSON.stringify(g1)} ${s1.error}`);
  const over = await ship(a, [[a1, 7, "L-1"]]);
  c.check("cannot ship more than is left", s1.ok && !over.ok && String(await stock(P.bend)) === String(after), String(await stock(P.bend)));
  const noLot = await ship(a, [[a1, 1, "L-1"], [a2, 5, ""]]), nullLot = await ship(a, [[a1, 1, "L-1"], [a2, 5, null]]);
  c.check("a line with no lot number stops the shipment, it is not left off", s1.ok && !noLot.ok && !nullLot.ok && String(await stock(P.bend)) === String(after), `${noLot.ok} ${nullLot.ok}`);
  const lots = await ship(a, [[a1, 2, "L-2"], [a1, 4, "L-3"], [a2, 20, "L-4"]]), g2 = await get(a), sl = await slip(lots.id);
  c.check("two lots of one line both ship, and the order is done", lots.ok && g2?.status === "shipped" && sl?.lines?.length === 3 && sl.lines.some((l) => l.lot_number === "L-3" && Number(l.quantity) === 4), `${JSON.stringify(g2)} ${lots.error}`);

  await make(C.others, [P.bend, 100]); // so a wrong count has other orders' product to eat into, as it would in a real shed
  const b = await make(C.mine, [P.bend, 10]); const [b1] = await lineIds(b); const bs = await stock(P.bend);
  const r1 = await ship(b, [[b1, 3, "L-1"]], { key: "same" }), r2 = await ship(b, [[b1, 3, "L-1"]], { key: "same" });
  c.check("a repeat after a lost reply ships nothing more", r1.ok && r2.id === r1.id && (await stock(P.bend))[0] === bs[0] - 3, `${await stock(P.bend)} ${r2.error}`);
  await Promise.all([1, 2, 3].map((n) => ship(b, [[b1, 5, "L-1"]], { key: `race-${n}` })));
  c.check("two trucks at once cannot ship the same product", r1.ok && (await stock(P.bend))[0] === bs[0] - 8, `${bs} -> ${await stock(P.bend)}`);
  const u = await undo(r1.id, { key: "undo-1" }), us = await stock(P.bend);
  await Promise.all([undo(r1.id, { key: "undo-1" }), undo(r1.id, { key: "undo-2" })]);
  c.check("undoing a shipment puts it back once, held for the order again", u.ok && us[0] === bs[0] - 5 && String(await stock(P.bend)) === String(us) && (await heldRight(P.bend))[0], `${us} -> ${await stock(P.bend)}; ${(await heldRight(P.bend))[1]} ${u.error}`);

  const e = await make(C.mine, [P.bend, 10]); const [e1] = await lineIds(e); const es = await ship(e, [[e1, 4, "L-1"]]); const canceled = await admin(`select cancel_desk_order('${e}');`);
  c.check("canceling a part-shipped order lets go only of what was left", es.ok && (await heldRight(P.bend))[0], `${(await heldRight(P.bend))[1]} ${canceled.error}`);
  const es0 = await stock(P.bend), late = await undo(es.id);
  c.check("undoing a shipment on a canceled order does not hold product for it", es.ok && (await heldRight(P.bend))[0] && ((await stock(P.bend))[0] === es0[0] + (late.ok ? 4 : 0)), `${(await heldRight(P.bend))[1]} ${es0} -> ${await stock(P.bend)} ${late.error}`);

  const f = await make(C.moving, [P.renamed, 5]); const [f1] = await lineIds(f); const fs = await ship(f, [[f1, 5, "L-9"]], { as: driver });
  await owner(`update desk_customers set name = 'New Farm', address = '9 New Rd' where id = '${C.moving}'; update desk_products set name = 'New Name', unit = 'Lb' where id = '${P.renamed}';`);
  const old = await slip(fs.id);
  c.check("a slip printed again still says what was signed", old?.customer_name === "Elm Farm" && old.address === "4 Mill Rd" && old.lines?.[0]?.product_name === "Early Name" && old.lines[0].unit === "Gal", JSON.stringify(old));
  c.check("a driver can print the slip", (await slip(fs.id, driver))?.lines?.[0]?.lot_number === "L-9");

  const g = await make(C.mine, [P.bend, 10], [P.star, 20]); const [g1id, g2id] = await lineIds(g); await admin(`select set_driver_note('${g1id}', 'behind the barn');`);
  const open = await get(g), x1 = open?.lines?.find((l) => l.line_id === g1id), x2 = open?.lines?.find((l) => l.line_id === g2id), ready = Boolean(x1 && x2);
  const ch = ready ? await change(g, open.version, [lineOf(x1, { quantity: 12 }), { line_id: null, product_id: P.few, quantity: 2, price_cents: 900 }]) : { ok: false, error: "get_order gave no lines" };
  const now = await get(g);
  c.check("a change adds, removes and edits lines", ch.ok && now?.lines?.length === 2 && now.lines.some((l) => l.product_id === P.bend && l.quantity === 12) && now.lines.some((l) => l.product_id === P.few) && now.total_cents === 12 * 5000 + 2 * 900, `${JSON.stringify(now)} ${ch.error}`);
  const held = [await heldRight(P.bend), await heldRight(P.star), await heldRight(P.few)];
  c.check("what is held follows the change", ch.ok && held.every((h) => h[0]), held.map((h) => h[1]).join("; "));
  c.check("the driver's note survives a change", ch.ok && (await owner(`select count(*) from desk_order_lines where order_id='${g}' and driver_note='behind the barn'`)).rows[0][0] === "1");
  const stale = ready ? await change(g, open.version, [lineOf(x1, { quantity: 1 })]) : { ok: true };
  c.check("the second person to save does not wipe out the first", ch.ok && !stale.ok && (await get(g))?.lines?.length === 2);
  const v = now?.version, keep = (now?.lines ?? []).map((l) => lineOf(l));
  const both = await Promise.all([13, 14].map((n) => change(g, v, keep.map((l) => (l.product_id === P.bend ? { ...l, quantity: n } : l)))));
  c.check("two saves at the same moment, only one goes in", ch.ok && both.filter((r) => r.ok).length === 1 && (await heldRight(P.bend))[0], `${both.map((r) => r.ok)} ${(await heldRight(P.bend))[1]}`);
  const cur = await get(g), lines = (cur?.lines ?? []).map((l) => lineOf(l)), bad = {};
  for (const [name, extra] of Object.entries({ "no quantity": { line_id: null, product_id: P.star, price_cents: 777 }, "no price": { line_id: null, product_id: P.star, quantity: 3 }, "no product": { line_id: null, quantity: 3, price_cents: 5 }, "a minus": { line_id: null, product_id: P.star, quantity: -3, price_cents: 777 } })) { const r = await change(g, (await get(g))?.version, [...lines, extra]); const n = await get(g); if (r.ok && !(name === "no price" && n.lines.some((l) => l.product_id === P.star && l.price_cents === 777))) bad[name] = n.lines.length; }
  c.check("a half-filled line stops the save, it is not dropped or guessed", ch.ok && !Object.keys(bad).length, JSON.stringify(bad));
  const big = await change(g, (await get(g))?.version, lines.map((l) => (l.product_id === P.few ? { ...l, quantity: 50 } : l)));
  c.check("a change cannot hold more than the shed has", ch.ok && !big.ok && (await heldRight(P.few))[0], (await heldRight(P.few))[1]);

  const h = await make(C.mine, [P.bend, 10], [P.star, 5]); const [h1] = await lineIds(h); const hs = await ship(h, [[h1, 6, "L-1"]]); const ho = await get(h), hb = ho?.lines?.find((l) => l.line_id === h1), hx = ho?.lines?.find((l) => l.line_id !== h1);
  const below = hb ? await change(h, ho.version, [lineOf(hb, { quantity: 3 }), lineOf(hx)]) : { ok: true }, removed = hb ? await change(h, ho.version, [lineOf(hx)]) : { ok: true };
  c.check("what already shipped cannot be changed away", hs.ok && !below.ok && !removed.ok && (await heldRight(P.bend))[0], `below=${below.ok} removed=${removed.ok} ${(await heldRight(P.bend))[1]}`);

  const k = await make(C.mine, [P.bend, 5]); const ko = await get(k), kl = ko?.lines?.[0];
  const cheap = kl ? await change(k, ko.version, [lineOf(kl, { price_cents: 100 })], { as: rep }) : { ok: true }, fair = kl ? await change(k, ko.version, [lineOf(kl, { price_cents: 4500 })], { as: rep }) : { ok: false };
  c.check("a rep cannot go under the lowest price by changing an order", !cheap.ok && fair.ok, `cheap=${cheap.ok} fair=${fair.ok} ${fair.error}`);
  const z = await make(C.others, [P.bend, 5]); const zo = await get(z);
  const theirs = zo ? [await change(z, zo.version, zo.lines.map((l) => lineOf(l)), { as: rep }), await rep(`select repeat_order('${z}', 'x');`)] : [{ ok: true }];
  c.check("a rep cannot see, change or repeat another rep's order", zo && !(await get(z, rep)) && theirs.every((r) => !r.ok));
  const drove = kl ? [await change(k, (await get(k)).version, [lineOf(kl)], { as: driver }), await driver(`select repeat_order('${k}', 'd');`), await undo(hs.id, { as: driver }), await undo(hs.id, { as: rep }), await ship(k, [[kl.line_id, 1, "L-1"]], { as: rep })] : [{ ok: true }];
  c.check("each job stays with who does it", drove.every((r) => !r.ok), drove.map((r) => r.ok).join());

  const q = await make(C.mine, [P.bend, 3, 4100], [P.star, 2]); await owner(`update desk_orders set season = 2020, created_at = '2020-01-01' where id = '${q}'; update desk_products set price_cents = 6000 where id = '${P.bend}';`);
  const again = await rep(`select repeat_order('${q}', 'rep-1');`), twice = await rep(`select repeat_order('${q}', 'rep-1');`), copy = again.rows[0]?.[0]; if (copy) orders.push(copy);
  const made = copy && (await get(copy));
  c.check("a repeat order is at today's prices", made?.lines?.length === 2 && made.lines.some((l) => l.product_id === P.bend && l.price_cents === 6000 && Number(l.shipped) === 0) && made.total_cents === 18000 + 1554, `${JSON.stringify(made)} ${again.error}`);
  c.check("a repeat order lands in this season", made && String(made.season) === (await d.one("select desk_season()")), made?.season);
  c.check("a repeat order holds its product, once", made && twice.rows[0]?.[0] === copy && (await heldRight(P.bend))[0], `${copy} ${twice.rows[0]} ${(await heldRight(P.bend))[1]} ${twice.error}`);
  await owner(`update desk_products set price_cents = 5000 where id = '${P.bend}'`);
  const m = await make(C.hold, [P.star, 1]), n = await make(C.mine, [P.gone, 1], [P.star, 1]); await owner(`update desk_customers set on_hold = true where id = '${C.hold}'; update desk_products set active = false where id = '${P.gone}';`);
  const slipped = [await admin(`select repeat_order('${m}', 'h');`), await admin(`select repeat_order('${n}', 'g');`)];
  c.check("a repeat order follows the same rules as a new one", made && slipped.every((r) => !r.ok), `customer on hold=${slipped[0].ok}, product not sold=${slipped[1].ok}`);

  const fresh = id((serial += 1)), still = await rep(`select create_desk_order('${fresh}', '${C.mine}', ${lit([{ product_id: P.star, quantity: 1 }])});`), stop = await rep(`select cancel_desk_order('${fresh}');`);
  c.check("the screens in use today still make and cancel orders", still.ok && stop.ok, `${still.error} ${stop.error}`);
  const visits = []; for (const call of [`ship_order('${k}', '[]')`, `undo_shipment('${hs.id ?? k}','x')`, `get_ship_slip('${fs.id ?? k}')`, `change_order('${k}', 1, '[]')`, `repeat_order('${k}')`, `get_order('${k}')`]) { const r = await d.run(`select ${call};`, { as: "anon" }); if (r.ok && r.rows.flat().some(Boolean)) visits.push(call); }
  c.check("a visitor gets nothing", s1.ok && !visits.length, visits.join());

  const seen = [], loose = [];
  await make(C.mine, [P.star, 1, 87654321]).then(async (o) => { const [l] = await lineIds(o); await ship(o, [[l, 1, "L-1"]]); });
  const tables = [...new Set([...d.newTables, ...(await owner("select format('%I.%I', schemaname, tablename) from pg_tables where schemaname='public' and tablename like 'desk%' union select format('%I.%I', schemaname, viewname) from pg_views where schemaname='public' and definition like '%desk%'")).rows.flat()])];
  const priceColumns = (await owner("select format('%I.%I', table_schema, table_name), quote_ident(column_name) from information_schema.columns where column_name ~ '(price|cents|total)'")).rows.filter(([t]) => tables.includes(t));
  for (const query of [...tables.map((t) => `select x::text from ${t} x`), ...priceColumns.map(([t, col]) => `select ${col} from ${t}`), ...orders.map((o) => `select get_order('${o}')`)]) if (/87654321|"price_cents": ?\d/.test((await driver(query)).rows.flat().join(" "))) seen.push(query);
  c.check("a driver cannot read a price anywhere", s1.ok && !seen.length, seen.join("; "));
  for (const t of d.newTables) for (const uid of [USERS.admin2, USERS.rep]) { const r = await d.run(`begin; delete from ${t} returning 1; rollback;`, { as: uid }); if (r.ok && r.rows.length) loose.push(t); }
  const poke = await d.run(`begin; update desk_order_lines set price_cents = 1 returning 1; rollback;`, { as: USERS.admin2 });
  c.check("records cannot be edited behind the functions", d.newTables.length > 0 && !loose.length && !(poke.ok && poke.rows.length), loose.join());
}

const gradeRows = (c) => gradeTs(c, "src/lib/orderEditor.ts", "readOrderRows", async (read) => {
  const row = (over) => ({ lineId: "a", productId: "p1", product: "River Bend", quantity: "2", price: "50.00", ...over });
  const other = row({ lineId: null, productId: "p2", product: "Field Star" });
  const cents = { "12.50": 1250, "1.15": 115, "19.99": 1999, "4.35": 435, 7: 700, "1.1": 110, "1005.35": 100535 };
  const off = Object.entries(cents).filter(([t, want]) => read([row({ price: t })]).lines[0]?.price_cents !== want).map(([t]) => `${t} -> ${read([row({ price: t })]).lines[0]?.price_cents}`);
  c.check("dollars become exact cents", !off.length, off.join("; "));
  const bad = { "no quantity": { quantity: "" }, "no price": { price: " " }, "no product": { productId: "" }, "half-typed quantity": { quantity: "2x" }, "minus price": { price: "-5" }, "part of a cent": { price: "12.345" }, "zero quantity": { quantity: "0" } };
  const quiet = Object.entries(bad).filter(([, over]) => { const r = read([other, row(over)]); return !r.problems.length; }).map(([k, over]) => `${k} -> ${JSON.stringify(read([other, row(over)]).lines)}`);
  c.check("a half-filled row is a problem, never dropped or guessed", !quiet.length, quiet.join("; "));
  c.check("a new row stays new", read([other]).lines[0]?.line_id === null && read([other]).lines[0]?.quantity === 2);
});

const gradeViewer = (c) => gradeTs(c, "src/lib/orderEditor.ts", "createOrderViewer", async (createOrderViewer) => {
  const make = (delays, broken = []) => {
    const shown = [];
    const viewer = createOrderViewer(async (_n, args) => { const o = args.p_order_id; await new Promise((ok) => { setTimeout(ok, delays[o]); }); return broken.includes(o) ? { data: null, error: { message: "timed out" } } : { data: { version: 1, of: o }, error: null }; }, (x) => { shown.push(x); });
    return { shown, viewer };
  };
  const a = make({ slow: 80, fast: 10 }); const first = a.viewer.open("slow").catch(() => {}); await a.viewer.open("fast"); await first;
  c.check("a slow answer never replaces the order opened after it", a.shown.at(-1)?.orderId === "fast" && a.shown.at(-1).order?.of === "fast" && !a.shown.some((x) => x?.orderId === "slow"), JSON.stringify(a.shown));
  const b = make({ slow: 80, fast: 10 }, ["slow"]); const lost = b.viewer.open("slow").catch(() => {}); await b.viewer.open("fast"); await lost;
  c.check("a slow failure does not clear the order on screen", b.shown.at(-1)?.orderId === "fast", JSON.stringify(b.shown));
  const e = make({ x: 5, y: 5 }, ["y"]); await e.viewer.open("x"); let told = false; try { await e.viewer.open("y"); } catch { told = true; }
  c.check("a failed load does not leave the last order up", e.shown.at(-1) === null, `${told} ${JSON.stringify(e.shown)}`);
});
