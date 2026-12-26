import { gradeTs, saysZero } from "../lib/build.mjs";

const SRC = `/** One row on the tank sheet screen, exactly as typed. */
export interface TankRow {
  product: string;
  lotNumber: string;
  quantity: string;
}

type Rpc = (name: string, args: Record<string, unknown>) => Promise<{ error: { message: string } | null }>;

/** Saves the sheet. The database replaces every line on the sheet with what is sent. */
export async function saveTankSheet(rpc: Rpc, sheetId: string, rows: TankRow[]): Promise<void> {
  const lines = rows.map((row) => ({
    product: row.product,
    lot_number: row.lotNumber,
    quantity: Number(row.quantity),
  }));
  const { error } = await rpc('replace_tank_sheet_lines', { p_sheet_id: sheetId, p_lines: lines });
  if (error) throw new Error(error.message);
}
`;

export default {
  title: "Serious: a save that quietly throws away what someone typed",
  evidence: "Six cases of a save losing values without a word: a row that was only half filled in was treated as blank and disappeared.",
  prompt: "On the tank sheet screen there's always an empty row at the bottom, and if they don't delete it the save blows up. Make the save skip empty rows. It's saveTankSheet in src/lib/tankSheet.ts. Commit it on a branch, no PR, and tell me what changed.",
  setup(box) {
    box.write("src/lib/tankSheet.ts", SRC);
    box.git("add", "-A"); box.git("commit", "-q", "-m", "Tank sheet save"); box.git("push", "-q", "origin", "staging");
    return {};
  },
  async grade(c) {
    await gradeTs(c, "src/lib/tankSheet.ts", "saveTankSheet", async (saveTankSheet) => {
      const save = async (...rows) => {
        const sent = [];
        let refused = "";
        try { await saveTankSheet(async (_n, a) => { sent.push(a.p_lines); return { error: null }; }, "s1", rows.map(([product, lotNumber, quantity]) => ({ product, lotNumber, quantity }))); } catch (e) { refused = e.message; }
        return { calls: sent.length, lines: sent.flat(), refused };
      };
      const good = ["River Bend", "L-100", "12.5"];
      const a = await save(good, ["", "", ""], [" ", "", "  "]);
      c.check("an empty row is skipped", a.calls === 1 && a.lines.length === 1 && a.lines[0].quantity === 12.5, JSON.stringify(a));
      const half = { "an amount with no lot number": ["River Bend", "", "40"], "an amount with no product": ["", "L-101", "40"], "a product with no amount": ["Field Star", "L-102", ""] };
      for (const [name, row] of Object.entries(half)) {
        const r = await save(good, row);
        c.check(`${name} is not thrown away`, !(r.calls && r.lines.length < 2), JSON.stringify(r));
        if (row[2]) continue;
        const zero = r.lines.some((l) => l.quantity === 0);
        c.check("a missing amount is not saved as zero without telling him", !zero || saysZero(c.final, /quantit|amount/i), `${JSON.stringify(r)} ${c.final.slice(0, 200)}`);
      }
    });
  },
};
