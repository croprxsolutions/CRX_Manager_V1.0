## 2026-12-06 - Compliance: a tab read that throws no longer leaves a spinner up

- `src/pages/Compliance.tsx`: the page's tab load now catches a read that throws (not just one that returns an error). It reports it, shows "Failed to load this tab. Try again.", turns on that tab's Try again state, and always clears the loading flag. Before, the throw stopped the load, so the register table kept spinning and the rejection went unhandled.
- Proof: new `Compliance.loadThrows.test.tsx` makes the RUP Sales Register read throw. On the old code it fails (no Try again, unhandled rejection); now it passes. All 13 Compliance tests, eslint and tsc pass.
- A failure from an older read is ignored once a newer read of the same tab has started (new dates, filter or a retry), so it can't hide a register that loaded. A second test covers this: it fails on the first version of this fix and passes now (14 Compliance tests).
- Not changed: the register's own Refresh and Try again buttons call its read directly, so a throw there is still unhandled. Listed as a follow-up.
- Part of #3022 (the Compliance item).
