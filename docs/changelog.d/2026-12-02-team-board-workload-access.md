## 2026-12-02 - Team Board workload access and comment mentions

- #2962 requires an active user's JWT to read the workload summary, matching Team Board's database read policy. Calls without a user JWT, including bare `service_role` calls, are denied. The Chicago boards workload smoke check needs an active user JWT subject when rerun.
- #2961 skips self-mentions and deduplicates recipients on new comments, with the same notification text and parent-note link. Actual mention changes by active editors can alert newly mentioned people on live comments and notes. Alerts go only to active profiles and skip the author, editor and recipients already alerted for that comment. The alert records the comment author on insert and the signed-in editor on update.
- The migration is a local candidate. The SQL audit and focused Vitest checks inspect the source. Execution against PostgreSQL remains unverified.
