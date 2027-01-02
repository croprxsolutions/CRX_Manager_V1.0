## 2027-01-01 — A split that leaves off part of its job asks first, and can still be saved

**Decision (Mason, 2027-01-01):** "Warn, can still save", in chat, to this question: what should the app do when a product or the spraying charge of the job is left off a split.
**Why:** saving a split closes its job, and Create Invoice then refuses that job. A product nobody typed on the split was never billed, and nothing said so. Sometimes leaving it off is right, so it is not blocked.
**What this forbids/implies:** the database refuses such a save once, names what is missing, and takes it when the person says to save anyway. Their name and what was left off are kept in the activity entry. Never save it silently, and never turn the question into a hard block without a new answer from Mason.
