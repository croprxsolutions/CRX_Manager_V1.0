## 2027-01-01 - The migration number check warns when two folders hold drafts of the same migration

Mason approved this change to his 2026-11-02 rule on 2027-01-01. The commit check refused a migration when another local folder held the same file in another version, which is normal when one piece of work is stacked on another.

- **Now a warning:** the same file name with other content, while `Dev`, `staging` and `main` can all be read and none of them has that file.
- **Still refused:** a different migration with the same number, a changed copy of a migration that is on one of those branches, and any case where a branch or the file cannot be read.

What still enforces it: this check for real number clashes, git's own conflict when two drafts reach one branch, and the checks on GitHub for migrations already in `Dev`.
