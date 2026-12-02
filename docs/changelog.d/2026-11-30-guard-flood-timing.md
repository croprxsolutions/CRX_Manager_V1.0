## 2026-11-30 - Guard tests: the write-flood timing check no longer fails at random

- `.claude/hooks/guards.test.mjs`: the single 3-second bound on two SQL floods is split. The write-keyword literal
  (the original 4-second quadratic regression) must classify in under 1.5 s; it takes well under 100 ms. The 1.7 MB
  delete flood must be refused as `unclassifiable-writes` and finish in under 20 s; it takes 3 to 5 s on a busy
  4-core machine, so the old shared 3 s bound sat on the edge of normal run time and could fail a CI run at random.
- `.claude/hooks/live-testdata-lib.mjs`: `topLevel()` builds its result from whole runs instead of one character at a
  time, cutting the delete flood's garbage-collection time. Output is identical (checked against the old function on
  200,000 random strings of parentheses, letters and semicolons).
- Why: staging CI failed on 29 Nov on two unrelated merges (#2639, #2741), and the next pushes passed. Re-running every
  CI step on #2741's commit, only this timing assertion failed, and it failed every time on that machine.
- No gate loosened: the classifier's rules, budget and refusals are unchanged; the regression the timing check guards
  (a quadratic literal scan) is still caught with 40x headroom.
