## 2026-11-30 — Split stock retry after a later receipt correction

**Severity** MED. **Area** Product Setup staging-only synthetic Split stock pilot. **Status** OPEN.
**Owner:** Product Setup pilot owner, before widening the pilot.

The pilot retries the original split by finding its replacement receipt in the reversal history. If an admin later corrects or reverses that replacement, a retry can show a conflict or identify a later receipt. The original split is already recorded, so the retry makes no further stock movement. Keep the synthetic replacement intact while exercising retry. After a separate correction, inspect the receipt history for the original result.

Before widening the pilot, store the exact completed result against its original request and return that saved receipt ID independently of editable notes.
