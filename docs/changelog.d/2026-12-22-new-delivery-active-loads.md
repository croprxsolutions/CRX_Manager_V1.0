## 2026-12-22 - New Delivery offers only what is not already on another load

New Delivery now takes off what the order's other scheduled or in-progress deliveries already hold, the same rule the server uses when it saves (#4020). With 10 ordered, 2 delivered and 4 on another load it offers 4, not 8, and says how many are on other loads; a fully reserved line shows 0. If the other loads cannot be read, the form says so with Retry instead of offering too much. "Remaining After" on the delivery page shows exactly 0 for a fully allocated line.
