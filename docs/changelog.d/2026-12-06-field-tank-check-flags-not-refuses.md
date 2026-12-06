## 2026-12-06 - Field work: the tank check flags a mismatch instead of refusing the crew

What changed (database only, not yet live): a crew's pass save and the office's restore are no longer refused because a tank's sprayed gallons do not match the tank. A tank is flagged when gallons sprayed (acres x carrier rate) are more than 10% above gallons used (tank held less leftover), or a pass on it has no carrier rate. The office must fix the numbers or accept the mismatch (new office-only accept call, tied to the exact numbers seen) before closing; a closed job whose tank is later pushed over shows a flag. Nothing on a filed record is rewritten.

Not included: the office screen (flag list and Accept button) and the reworded close message; until the screen ships, an office close still stops on a mismatch, as today.
Accepting a tank mismatch is admin-only.
