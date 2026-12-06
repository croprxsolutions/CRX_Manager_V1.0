## 2026-12-02 — Blend-ticket scanner retirement awaits release

**Severity:** LOW. **Area:** Blend tickets. **Status:** PARTIAL.
**Owner:** Mason for live release. **Tracked:** #2563 item 1.

Staff enter hand tickets through **Create Manual**. The local candidate blocks new OCR jobs and returns a disabled response from the legacy Edge Function. Any existing queue entries, scanned images, and scan results are retained.

After the Edge redeploy, staff who click **Re-process OCR** and confirm see a toast saying scanning is turned off and to enter the ticket by hand. The button stays visible until it is removed. Remove the button after #2769 releases `src/pages/BlendTicketDetail.tsx`.

### Release steps

1. Before the live step, run this read-only count. OCR can no longer finish these jobs after retirement, and the queue prevents the associated tickets from being deleted. Tickets still marked `processing` also cannot be edited, and `failed` ones can no longer be retried with Re-process OCR.

   ```sql
   SELECT count(DISTINCT blend_ticket_id) AS affected_tickets
   FROM public.ocr_processing_queue
   WHERE status IN ('pending', 'processing', 'failed');
   ```

2. If the count is above zero, Mason decides how to clear the affected tickets before the live step.
3. Obtain Mason's yes to redeploy `process-blend-ticket` and apply the new migration through the release gates.
