## 2026-12-31 — Field crews read service names through `application_services_crew`

**Decision (Mason, 2026-12-25):** drivers and applicators see no money, so they read only a service's name and list details. The service record and blend recipe lines are for admin, Office and sales reps; returns are for admin and sales reps.
**Why:** same rule and pattern as customer records (`customers_crew`, 2026-12-06).
**What this forbids/implies:** a driver or applicator screen reads `application_services_crew`, never `application_services` or `blend_recipe_items`; a new service field reaches crews only when a migration adds it to the view. Two migrations, in order: `20270505000000_crew_service_view.sql`, then `service_recipe_office_read` (numbered after it) after the app that reads the view is live.
