## 2026-12-27 - Agents check open PRs for the same files before writing

- `AGENTS.md` › Start and Route gains one sentence: "Check open PRs for the same files." (Mason, 2026-12-27.)
- Why: on 2026-12-25 nine tool-speed PRs were built while another session already had five open PRs on the same scripts. One was discarded, three needed rework, and a further session was needed to untangle them.
- How: `gh pr list --state open --limit 200 --json number,title,files`, then reshape or drop work that touches the same files.
