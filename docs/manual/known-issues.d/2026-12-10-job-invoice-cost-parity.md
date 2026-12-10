## 2026-12-10 — Job and invoice cost can differ after catalog conversion (#3330)

Job saves use the full converted catalog rate for the job's internal cost. Job-to-invoice transfer still calculates invoice cost from the displayed whole-cent rate, including paths that use the sprayed quantity. For example, a 62.5¢/oz catalog conversion on 1,600 oz produces $1,000 on the job and $1,008 of internal cost on an invoice using 63¢/oz. Customer price is independent of this calculation.

Follow-up for the invoice lane. Use the saved job cost basis with the invoice's actual billed quantity and verify split allocations and the cost shown in margin reports. Keep posted invoice history as recorded pending a separate decision.
