## 2026-12-06 - Known issues: the field source selector line is marked fixed by #2886

- Follow-up from #3029 ("The known-issues line can be closed in the next docs pass").

### What changed
- `docs/manual/known-issues.d/2026-11-29-field-loads-2-1-followups.md` still listed "the dormant source selector treats every vendor-sourced line as free" as open. It now says it was fixed by #2886: `customerSuppliedFromSourceVendor` in `src/lib/jobSourcedFrom.ts` makes only the Customer vendor $0.

### Proof
- Read `src/lib/jobSourcedFrom.ts` on staging: only a vendor with `isCustomerSource` is treated as customer supplied.

### Not verified
- Docs only; no code changed.
