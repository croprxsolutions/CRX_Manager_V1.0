## 2026-12-15 — Check Amount on Payments (#4042)

Payments keeps a signed or malformed check amount visible for correction and prevents applying it. Correcting the amount preserves draft invoice allocations. Ordinary positive checks still accept a dollar sign and grouped thousands.

This change covers the Check Amount field. Individual invoice entries are tracked separately in #4048.
