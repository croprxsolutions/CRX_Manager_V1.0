# Sprayer Packet Feature — TODO (deferred)

**Status (checked 2026-12-02):** Candidate for removal pending a line-by-line scope comparison and Mason's review. The Applicator Field Sheet (`src/lib/applicatorSheetPdf.ts`, added 2026-06-25, print options in `PrintOptionsDialog.tsx`) already prints the customers, fields with acres, chemicals and rates, a hand-fill applied-acres column and weather fields, and field-paper work merged 2026-11-24 to 2026-11-29 added an optional safety sheet (#2468), a Maps Only print (#2458), field directions (#2456), spray-order numbers on printed maps (#2455) and saved hazards on the sheet (#2723, #2745). I did not compare it line by line with the scope below or find a recorded Mason sign-off that it replaces the packet. Original status: awaiting design pass; do NOT start without explicit Mason approval.

## Scope (per Mason's audit Q1, 2026-05-06)

A printable packet for sprayer applicators with:

- Customer + address
- Fields with map preview AND acres
- Chemicals + rates + mixed rate per acre
- Applicator signature line
- Wind / temperature / date lines

**Excluded:** EPA registration numbers, service fee.

**Letterhead:** West York, IL (per Mason's audit Q2).

## Estimated effort

Significant — likely:

- New page/component (likely under `/jobs/:id/sprayer-packet` or similar)
- New PDF generation flow (extend `src/lib/reportPdf.ts` patterns)
- Possibly a new RPC `get_sprayer_packet_data(p_job_id)` to aggregate customer + fields + chemicals + rates
- Map preview integration (Mapbox already in the bundle)
- Applicator signature input (could leverage existing signature capture if present)

## Why deferred

Wave 4 closes the Phase 4 audit. Sprayer packet is a NEW feature, not a fix. It needs a design pass on:

- Single-customer vs multi-customer packet
- One packet per job vs one packet per delivery
- Whether to include re-printing (signed copy archival)
- Print format (PDF only? printable HTML too?)
- Whether the "mixed rate per acre" calc needs new data not currently captured on quotes/orders

Open these questions with Mason before starting build.
