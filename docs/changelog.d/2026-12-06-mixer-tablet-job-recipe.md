## 2026-12-06 - Mixer tablet: the job recipe is on screen

The mixer tablet (`/mixer`, still switched off) now shows a read-only **Job recipe** panel on the confirm-load screen for each ticked job: product, rate per acre, the total for the acres left, and whether CRX stock or the customer supplies it. It never shows prices or costs. It does not show a water rate: the product lines' diluent field can disagree with the job's spray volume.

The tablet now reads the plan through `get_mixable_job_recipe` (#3155) instead of the crew-only view, so a mixer who is not on the job's crew sees the plan and can start a job's first load from it. Before, that mixer was told "No plan is visible to you". A job with no planned products still cannot start its first load; the screen now says to ask the office to add them.

No database change.
