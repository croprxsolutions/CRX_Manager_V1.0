## 2026-12-21 — Remove the Re-process OCR button from blend tickets (#2563 item 1)

The blend ticket detail page no longer shows the Re-process OCR button, its confirmation dialog, or the handler behind them. The button only ever answered "scanning is turned off." Existing scanned images, the raw OCR text viewer, the confidence display, and hand editing are unchanged, and blend-ticket billing is unchanged.

A read-only check of the live system found the rest of the scanner retirement already in place: the migration that refuses new scan jobs is applied, the deployed `process-blend-ticket` function has scanning turned off, and the scan queue holds no rows, so no ticket is waiting on a scan. The known-issue entry for this release is closed.
