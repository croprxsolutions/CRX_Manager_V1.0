## 2026-12-27 - The `/audit` frontend step checks the whole app

Step 2 of the `audit` skill ran `scripts/validate-frontend.sh` with no option. That mode scans only staged files, so on a clean copy it checked nothing and passed. The step now uses `--all`, which scans every `.ts` and `.tsx` file under `src/`, and says to run it in the background because it takes about 7 minutes.

The script itself, the pre-commit hook and every other audit step are unchanged.
