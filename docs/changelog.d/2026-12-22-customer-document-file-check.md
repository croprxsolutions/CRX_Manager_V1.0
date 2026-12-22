## 2026-12-22 - Customer Documents checks the stored file and confirms late saves (#3834, #3842)

- After a document record saves, the screen asks the existing `customer-document-files` download action whether the stored file is there, and stops at the answer without fetching the bytes. A missing file is explained on its row (remove the record, upload again) and the draft is kept. Pop-up messages name no file; the row does. A check that cannot finish says so and offers "Check file"; it is never reported as missing.
- A save that finishes after the page closes is confirmed when the same person is back in the same customer record. Other customers' pages and other users never see it. The waiting message lives in the browser tab's memory, so a reload clears it.
- Changing the file before a possible-duplicate question is answered now says nothing was uploaded, and a failed duplicate check sends its real cause to Sentry.
- Screen only: no migration, no Edge Function change, no new way to write or delete a stored file.
