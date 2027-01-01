## 2027-01-01 - Vercel builds a site only for main, staging and Dev

Pull request branches no longer get a Vercel preview site. Those sites used the live database, so anything saved there changed real data, and they were most of the Vercel builds we pay for.

`scripts/vercel-ignore-build.sh` now skips every branch except `main`, `staging` and `Dev`, also for a commit marked `[force build]`. A production build, or a build without a branch name, follows the old rules. The required Vercel check still turns green on a pull request, and CI still builds the app there.

Try work on the Dev or staging site after its merge. A branch picks this up once it has the latest `Dev` or `staging`.

To undo: revert this pull request.

No application or database changes.
