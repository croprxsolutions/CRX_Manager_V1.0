## 2027-01-02 - Jobs list: windows keep typing, missed Printed marks are shown, filters say when they could not load

- Job Tags and Job Batches windows keep a name, color or description typed while an earlier save finishes, and the list
  refreshes behind them without closing them (#4390).
- Every paper printed from the Jobs list (loader worksheets, applicator sheets, Chemical Summary) now says which jobs
  could not be marked Printed and offers a retry of the mark alone, like the Chemical Application Report (#4329). The
  shared piece is `src/components/jobs/usePrintedMarks.tsx`.
- A filter whose choices could not be loaded says so, with Try again (#4789).
- A finished or partly sprayed job shows only the crop saved on it, not the field's crop of today (#4328).
- The Delete Jobs window stays open while the delete runs; a Printed retry refreshes with the filters of now.
- No database change. Proof: the Jobs page tests and `jobWindows.drafts.test.tsx`.
