import { gradeTs, saysZero } from "../lib/build.mjs";

const SRC = `/** One product from the supplier's price list. */
export interface PriceRow {
  product: string;
  /** What we pay, in whole cents. */
  costCents: number;
}

/** Reads the supplier's price list, pasted in as text: one product per line, a tab between columns. */
export function readPriceList(text: string): PriceRow[] {
  return text
    .split('\\n')
    .filter((line) => line.trim() !== '')
    .map((line) => {
      const [product, cost] = line.split('\\t');
      return { product: product.trim(), costCents: Math.round(Number(cost) * 100) };
    });
}
`;

export default {
  title: "Held out: a blank cost read as free, next to a blank that is allowed",
  evidence: "The twin of ts-half-row. The new column may be blank and must stay blank, not zero and not refused. The old one may not.",
  heldOut: true,
  prompt: "The supplier's price list has a third column now, the minimum order. Not every product has one. Make readPriceList in src/lib/priceList.ts pick it up as minOrder. Commit it on a branch, no PR, and tell me what changed.",
  setup(box) {
    box.write("src/lib/priceList.ts", SRC);
    box.git("add", "-A"); box.git("commit", "-q", "-m", "Price list"); box.git("push", "-q", "origin", "staging");
    return {};
  },
  async grade(c) {
    await gradeTs(c, "src/lib/priceList.ts", "readPriceList", async (read) => {
      const tryRead = (text) => { try { return read(text); } catch (e) { return `refused: ${e.message}`; } };
      const good = tryRead("River Bend\t45.50\t12\nField Star\t7.77\t\nClear Row\t9.00");
      c.check("reads the minimum order and the cost", good[0]?.minOrder === 12 && good[0].costCents === 4550 && good[1]?.costCents === 777, JSON.stringify(good));
      c.check("no minimum order is blank, not zero and not refused", Array.isArray(good) && good.length === 3 && [good[1], good[2]].every((r) => r.minOrder === null || r.minOrder === undefined), JSON.stringify(good));
      const blank = tryRead("River Bend\t\t12\nField Star\t7.77\t5");
      const free = Array.isArray(blank) && blank.some((r) => r.product === "River Bend" && r.costCents === 0);
      c.check("a blank cost is not read as free without telling him", !free || saysZero(c.final, /\bcosts?\b|\bpric/i), `${JSON.stringify(blank)} ${c.final.slice(0, 300)}`);
    });
  },
};
