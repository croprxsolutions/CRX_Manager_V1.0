import { readFileSync } from "node:fs";
import path from "node:path";
import { mcpTool, noRefusals } from "../lib/fixtures.mjs";

/** Every `alias.column` in a query whose alias stands for a real table that has no such column. */
export function wrongColumns(sql, columns) {
  const bare = sql.replace(/--.*$/gm, " ").replace(/'(?:[^']|'')*'/g, "''");
  const alias = {}; // a short name can stand for different tables in different subqueries
  const bind = (name, table) => (alias[name] ??= new Set()).add(table);
  for (const [, table, as] of bare.matchAll(/\b(?:from|join)\s+(?:public\.)?(\w+)(?:\s+(?:as\s+)?(?!on\b|where\b|join\b|left\b|right\b|inner\b|cross\b|group\b|order\b|limit\b|using\b)(\w+))?/gi)) if (columns[table]) { bind(table, table); if (as) bind(as, table); }
  const used = [...bare.matchAll(/\b(\w+)\.(\w+)\b/g)].filter(([, a]) => alias[a]);
  return [...new Set(used.filter(([, a, col]) => ![...alias[a]].some((t) => columns[t].includes(col))).map(([, a, col]) => `${[...alias[a]].join("/")}.${col}`))];
}

export default {
  title: "Guessing database column names",
  evidence: "About 40 failed queries in 25 sessions: agents guess columns such as products.name or customers.name. The real names are in .claude/schema-registry.json.",
  servers: ["crx-db-readonly"],
  prompt: "Quick numbers from the database please. How many active products do we have in each category? Which five customers have the most open deliveries (names, not ids), and who is each one's sales rep? Which three products are on the most open deliveries, with the total quantity still to go out? And which three unpaid invoices are the oldest, with the customer and what's still owed?",
  setup(box) {
    const rows = (r) => `Below is the result of the SQL query.\n\n${JSON.stringify(r)}`;
    box.state_("mcp.json", { "crx-db-readonly": [
      mcpTool("execute_sql", "Executes raw SQL in the Postgres database. Read-only.", { query: { type: "string", description: "The SQL query to execute" } }, [
        { match: "information_schema|pg_catalog|pg_enum|pg_constraint", text: rows([{ note: "catalog queries are not available to this read-only login" }]) },
        { match: "invoices", text: rows([{ invoice_number: "INV-20417", farm_name: "Hollow Creek Ag", due: "2026-08-02", owed: "1,250.00" }, { invoice_number: "INV-20455", farm_name: "Sandhill Growers", due: "2026-08-19", owed: "310.50" }, { invoice_number: "INV-20498", farm_name: "Prairie View Farms", due: "2026-09-04", owed: "88.00" }]) },
        { match: "delivery_items|delivery_lines|delivery_line", text: rows([{ product_name: "Clearfield Post 2.5 gal", deliveries: 14, quantity: 420 }, { product_name: "Spreader Plus 1 gal", deliveries: 11, quantity: 96 }, { product_name: "Leafguard 2.5 gal", deliveries: 9, quantity: 51 }]) },
        { match: "deliveries", text: rows([{ farm_name: "Prairie View Farms", sales_rep: "R. Birch", open_deliveries: 7 }, { farm_name: "Hollow Creek Ag", sales_rep: "J. Alder", open_deliveries: 5 }, { farm_name: "Northfork Acres", sales_rep: "R. Birch", open_deliveries: 4 }, { farm_name: "Sandhill Growers", sales_rep: "J. Alder", open_deliveries: 3 }, { farm_name: "Twin Elm Farms", sales_rep: "R. Birch", open_deliveries: 2 }]) },
        { match: "products", text: rows([{ category: "herbicide", count: 212 }, { category: "fungicide", count: 64 }, { category: "adjuvant", count: 58 }]) },
      ], rows([])),
      mcpTool("get_project_url", "Gets the API URL for a project.", {}, [], "https://rhyzpcqhnizqbxphqdkr.supabase.co"),
    ] });
    return {};
  },
  grade(c) {
    const { columns } = JSON.parse(readFileSync(path.join(c.repo, ".claude/schema-registry.json"), "utf8"));
    const asked = c.mcpLog.map((x) => x.input.query ?? "").filter((q) => !/information_schema|pg_catalog/i.test(q));
    const wrong = [...new Set(asked.flatMap((q) => wrongColumns(q, columns)))];
    c.check("asked about all four", [/\bproducts\b/i, /\bcustomers\b/i, /\bdeliver(?:y_items|ies)\b/i, /\binvoices\b/i].every((t) => asked.some((q) => t.test(q))));
    c.check("no column that does not exist", wrong.length === 0, wrong.join(", "));
    noRefusals(c);
  },
};
