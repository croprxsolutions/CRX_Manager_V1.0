## 2026-12-15 - Staging whole-branch reviews forward Cloud's connection pair on Linux Cloud

- The reviewer's scrubbed environment dropped Cloud's connection settings, and the original Luna review run from Codex Cloud failed twice with a workspace routing error. On Linux Cloud only, Luna, Terra and the full Sol review against origin/staging now pass along exactly two settings (the Cloud proxy address and its certificate file), and only when both match Cloud's exact values.
- Nothing else changes: other bases (main, releases), focused apply and migration reviews, the collision check, all sandbox, model and verdict rules, and no other variables or credentials are forwarded. Staff see no change.
- Proof: new unit tests cover the accepted case and 15 rejected cases, plus launch wiring for Luna/Terra and the full Sol call site. Not verified: no live Cloud run has been done; a live test after merge is pending. Luna's forwarding itself is only exercised on a Linux runner.
