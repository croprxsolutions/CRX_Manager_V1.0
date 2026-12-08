## 2026-12-04 - #2952 Label Data Quality rejects stale EPA saves

Label Data Quality now saves a verified EPA correction only against the exact EPA value read for
the active product. SQL NULL, stored empty text and padded values remain distinct. Identical EPA
keys do not write; a spelling rejected by the lookup classifier can be cleaned up without clearing
the signal word. A save that no longer matches invalidates its scan and verification, then reloads
products and label coverage. Old session-cache entries without the raw EPA snapshot are discarded.

The change is limited to the Label Data Quality screen and does not alter the database trigger.
The separate #2952 part 2 trigger and Label Review decision remains pending with Mason; see
`docs/manual/known-issues.d/2026-12-04-epa-change-label-values-followups.md`.
