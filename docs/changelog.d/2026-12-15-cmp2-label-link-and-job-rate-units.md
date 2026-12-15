## 2026-12-15 - Printed label precision needs the registered label link; booking jobs refuse per-acre stock units (v0.5.0 apply review 3)

- A label correction that records the printed number (its decimal places) is now accepted only with the label link saved on that EPA registration. Any other link, or a registration with no label on file, is refused with a message naming the link to use. Corrections without a printed number are unchanged.
- A chemical line on a job scheduled from a booking can no longer store a per-acre unit (for example "gal/ac") as its stock unit, even when the line has no price. The refusal names the product. Existing lines are not changed, and updating one without changing its unit still works.
