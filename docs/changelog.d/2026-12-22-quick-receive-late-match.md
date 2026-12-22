## 2026-12-22 - Quick Receive ignores replies from an abandoned match

If staff leave Quick Receive while products are being matched, or a saved receipt from another tab replaces the form, a match reply that arrives later no longer shows a message, changes the new shipment, or holds its form locked (#4282). A failure of the current match still shows and can be tried again. Screen only: what is matched, sent, saved and received is unchanged. Tests: `src/components/receiving/QuickReceivePanel.lateMatch.test.tsx`.
