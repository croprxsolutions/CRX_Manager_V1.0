## 2027-01-02 — CRX Dev has its own database reference

Run `node scripts/regenerate-schema-registry.mjs --dev` to refresh `.claude/schema-registry.dev.json` from CRX Dev using read-only queries. The file lists the schema and recorded migrations for Dev. The shared registry, generated TypeScript types and database stay unchanged.
