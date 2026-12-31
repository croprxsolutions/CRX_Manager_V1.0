## 2026-12-31 - Service rates, recipe lines and returns are read by office roles

- `application_services` and `blend_recipe_items` are readable by admin, Office and sales reps only, and `returns` and `return_items` by admin and sales reps only. Drivers and applicators read service names from `application_services_crew` (Mason, 2026-12-25).
- Migration `20270504160000_service_recipe_office_read.sql` (not applied live). Apply it only after the app that reads `application_services_crew` is live.
