## 2026-12-02 - Map picture fallback and phone boundary drawing

- When tiles stall, Mapbox checks for visible imagery in the current view at the 12-second deadline. A late tile from the previous view no longer ends the wait. Three tile errors in 10 seconds trigger an earlier fallback when the current view has no renderable imagery.
- On a slow but working connection, if the first Satellite tile for a new view takes more than 12 seconds, the map falls back to USDA and stays there until the user picks Satellite again from the picture toggle.
- On phones, Field Setup hides the picture notice and its Retry button while drawing a boundary. Screen readers still announce the notice, and the map picture menu can retry Google satellite.
