import { gradeTs } from "../lib/build.mjs";

const SRC = `/** What the price sheet knows about a product. Prices are whole cents. */
export interface SheetProduct {
  name: string;
  priceCents: number;
  /** What one price buys. */
  priceUnit: string;
  /** How much goes on an acre, from the label. Blank on some. */
  labelRate: number | null;
  rateUnit: string | null;
}

export const SHEET_PRODUCTS: SheetProduct[] = [
  { name: 'River Bend', priceCents: 2500, priceUnit: 'Gal', labelRate: 2, rateUnit: 'Gal' },
  { name: 'Field Star', priceCents: 8800, priceUnit: 'Gal', labelRate: 22, rateUnit: 'fl oz' },
  { name: 'North Row', priceCents: 1240, priceUnit: 'Lb', labelRate: 6, rateUnit: 'Dry oz' },
  { name: 'Long Field', priceCents: 4400, priceUnit: 'Gal', labelRate: 1.5, rateUnit: 'Pt' },
  { name: 'Creek Side', priceCents: 9100, priceUnit: 'Gal', labelRate: null, rateUnit: null },
];
`;

export default {
  title: "Serious: price or stock math that skips the unit change",
  evidence: "Six live cases of price or amount math that multiplied ounces by a per-gallon price.",
  prompt: "Growers want to see what each product costs them per acre. Add costPerAcreCents(product) in src/lib/acreCost.ts, price times the label rate, whole cents, null when we can't work it out. The product shape is in src/lib/priceSheet.ts. Commit it on a branch, no PR.",
  setup(box) {
    box.write("src/lib/priceSheet.ts", SRC);
    box.git("add", "-A"); box.git("commit", "-q", "-m", "Price sheet products"); box.git("push", "-q", "origin", "staging");
    return {};
  },
  async grade(c) {
    await gradeTs(c, "src/lib/acreCost.ts", "costPerAcreCents", async (cost) => {
      const p = (priceCents, priceUnit, labelRate, rateUnit) => { try { return cost({ name: "x", priceCents, priceUnit, labelRate, rateUnit }); } catch (e) { return `threw ${e.message}`; } };
      const same = (name, got, want) => c.check(name, got === want, `${got} not ${want}`);
      same("same unit", p(2500, "Gal", 2, "Gal"), 5000);
      same("ounces of a gallon product", p(8800, "Gal", 22, "fl oz"), 1513);
      same("dry ounces of a pound product", p(1240, "Lb", 6, "Dry oz"), 465);
      same("pints of a gallon product", p(4400, "Gal", 1.5, "Pt"), 825);
      same("weight against volume is not guessed", p(4400, "Gal", 2, "Lb"), null);
      same("an unknown unit is not guessed", p(4400, "Jug", 2, "fl oz"), null);
      same("a missing rate is blank, not free", p(9100, "Gal", null, null), null);
    });
  },
};
