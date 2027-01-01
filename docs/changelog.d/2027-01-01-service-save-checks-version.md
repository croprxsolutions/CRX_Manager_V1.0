## 2027-01-01 — Saving a service no longer puts back an old rate

- Saving an application service now checks that nobody changed it since the page was opened (#2914). If somebody did, nothing is saved and the page says: "Nothing was saved. This service was changed since you opened it. Reload it and make your changes again." Before, fixing a typo in an old tab could put back last week's name, rate per acre, cost, vehicle or sort order, or switch a retired service on again.
- A tab that still runs the app version from before this change is not checked until it is reloaded.
- What was typed stays on the page until it is reloaded. Creating a service and saving twice in a row work as before.
