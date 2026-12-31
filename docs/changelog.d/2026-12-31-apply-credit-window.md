## 2026-12-31 — Apply Credit stays with its own invoice and survives a reload

- **Invoice page:** a list of credit memos, or a reply, that arrives after moving to another invoice no longer opens or changes that invoice's window (#4342, first item of #4311).
- **Lost reply:** if a credit's confirmation is lost, reloading and choosing Apply credit again finishes the same request, so the credit is applied once.
- **Screen only.** No database change. Contract: `docs/plans/2026-12-31-apply-credit-window-CONTRACT.md`.
