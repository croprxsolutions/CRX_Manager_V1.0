## 2026-12-13 - UI docs: one list of screen widths, tab count bubbles match the code

The UI rulebook (`docs/workflows/UI_PATTERNS.md`) and `DESIGN.md` gave agents two different lists of screen widths to check. There is now one list in the rulebook's Layout line (phones 360, 390, 430; 768, 820, 1024, 1180; desktop 1280, 1366, 1440, 1920), and the other two places point to it.

The count bubble rules now match `Tabs.tsx`: an unselected tab's count is Green Wash with green text (jump pills keep gray-100). `DESIGN.md`'s `tab-count-active` token was the old light-green look; it is now solid green with white text, and `tab-count` covers the unselected tab. Docs only; no app behaviour changes.
