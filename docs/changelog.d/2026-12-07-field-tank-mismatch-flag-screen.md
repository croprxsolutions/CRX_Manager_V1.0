## 2026-12-07 - Field job: tank mismatch flags and the admin Accept button (#3206)

What changed (screen only): a field job's Applied Info section now lists its tank mismatch flags for the office (admins and sales reps), on open and closed jobs. Each flag shows the rig, when it was mixed, why it is flagged and the tank's numbers (held, carried in, leftover, used, sprayed). An admin can accept a flag after a confirm step; the acceptance is tied to the exact numbers shown, so a tank that changed in the meantime is refused and the list reloads. Sales reps see the flags but no Accept button. Uses the database calls from 20270419170000 (#3188); no database change.

Release: ships with or after #3188 (Mason: the two go live together).
