-- Read-only, including soft-deleted quotes to match the backfill's exact scope.
-- Paste the result into the PR before requesting backfill approval.
SELECT public.compute_season((created_at AT TIME ZONE 'America/Chicago')::date) AS derived_season,
       count(*) AS null_season_quotes
FROM public.quotes
WHERE season IS NULL
GROUP BY 1
ORDER BY 1;
