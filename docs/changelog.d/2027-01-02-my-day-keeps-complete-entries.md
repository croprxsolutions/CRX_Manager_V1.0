## 2027-01-02 - My Day keeps what was typed into Complete Job, and the Dispatched List keeps an unfinished reassignment

- My Day: notes, weather, gallons and acres typed into Complete Job are kept per job until the job is completed or the page closes. Tapping
  Complete Job again, opening another job's form, Cancel, a list refresh or a refused send no longer erases them (#4274). When
  the office changed the plan, acres nobody typed take the new plan; typed acres stay.
- My Day: the confirm box names the acres sprayed, and the completion says they were confirmed. A sales rep completing a
  job from a booking someone else made was refused without that (#3806).
- Dispatched List: a reassignment whose reply was lost stays listed as unfinished when its retry is refused because of a
  role change, not only for page access (#4400). The note after a reload now says the list shows the reassignment.
- No database change. Proof: the FieldView and DispatchBoard test files, each new case failing on the old code.
