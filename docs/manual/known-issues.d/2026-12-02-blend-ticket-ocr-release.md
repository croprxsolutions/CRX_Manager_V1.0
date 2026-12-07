## 2026-12-02 — Blend-ticket scanner retirement awaits release

**Severity:** LOW. **Area:** Blend tickets. **Status:** PARTIAL.
**Owner:** Mason for live release. **Tracked:** #2563 item 1.

Staff enter hand tickets through **Create Manual**. The local candidate blocks new OCR jobs and returns a disabled response from the legacy Edge Function. Any existing queue entries, scanned images, and scan results are retained.

After the Edge redeploy, staff who click **Re-process OCR** and confirm see a toast saying scanning is turned off and to fix the fields on the existing ticket, not create a second one. The button stays visible until it is removed. Remove the button after #2769 releases `src/pages/BlendTicketDetail.tsx`.

### Release steps

1. Before the live step, run this read-only count. Once the worker is disabled, OCR can no longer finish these jobs. `pending` and `processing` queue rows also block deleting their tickets, and `processing` tickets cannot be edited. `failed` tickets can still be deleted but can no longer be retried with Re-process OCR.

   ```sql
   SELECT count(DISTINCT blend_ticket_id) AS affected_tickets
   FROM public.ocr_processing_queue
   WHERE status IN ('pending', 'processing', 'failed');
   ```

2. If the count is above zero, Mason decides how to clear the affected tickets before the live step.
3. Obtain Mason's yes, then apply the new migration FIRST through the release gates (this closes the queue), re-run the count, and reconcile any remaining tickets while the old worker can still finish them.
4. Only then redeploy the disabled `process-blend-ticket`.
