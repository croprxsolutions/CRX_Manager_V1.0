## 2026-12-22 - Inventory summary cards keep units apart

The quantity cards at the top of the Inventory page added gallons, pounds and other units into one number, so a
shortage in one unit could look like a surplus (#4019).

- Each quantity card now shows one total per stock unit. Units are never added together, and the Net Position icon is red when any unit is short.
- The cards, the phone cards, the table's Net Position, Planned and Delivered YTD columns and the PDF's Net column show up to 4 decimals. A small balance such as 0.04 no longer reads as 0. The table's On Order, Total on Floor and Committed columns already showed the full number and are unchanged.
- The cards sit seven across only on screens 1280 pixels and wider (was 1024), which gives long quantities more room. A long one can still wrap in a narrow card.

Display only: no stored quantity, formula or database function changed.
