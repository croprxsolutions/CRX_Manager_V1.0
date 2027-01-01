## 2027-01-01 — Chemical Application Report prints the day it was really sprayed

- On a finished ordinary job, the Chemical Application Report now prints the date, time and applicator from the filed spray record. Before, it printed the planned date and the assigned applicator, even when somebody else sprayed on another day (#3449). Printing from the Jobs list and from the job page give the same answer.
- A filed record without a name prints "Not recorded", and one without a time prints no time. The plan never fills the gap. A job with no filed record still prints its plan. Older records that saved only the person's id look up the name.
- The summaries and the applicator sheet print no such header, so they skip the name lookup and a failed lookup cannot drop a job from them.
- No database change.
