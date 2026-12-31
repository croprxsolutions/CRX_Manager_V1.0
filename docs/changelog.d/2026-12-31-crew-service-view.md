## 2026-12-31 - Crew screens read service names through their own view

- New read-only database view `application_services_crew` with a service's name, active flag and list order. The Jobs list's Type filter and the crew job page read it; office pricing screens are unchanged. Same pattern as `customers_crew`.
- Migration `20270505000000_crew_service_view.sql` (not applied live). A second PR follows once this one is live.
