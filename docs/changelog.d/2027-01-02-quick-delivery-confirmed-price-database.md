## 2027-01-02 - A quick delivery saves the prices that were confirmed (database step)

- A quick delivery could be saved at another price than the one on the confirmation, when the price, the customer's price level or the standing discount changed while the form was open. Example: $100.00 confirmed, $125.00 saved. A standing discount was never shown at all.
- The database can now work out the exact figures before the save, standing discount and invoice total included. A save that sends those figures back is refused when anything has changed, and nothing is saved.
- Today's screen does not send them yet. Until its own change ships, a delivery whose line price moved is refused with "Failed to create quick delivery"; close the form and open it again for the new price. The standing discount is still not shown there.
- Trying the same save again still gives the first delivery, whatever changed since. A rare gap is closed there: if the saved record of the first try expired during the second, a second delivery could be made. Prices, discounts and who may create a quick delivery stay as they were.
- Database change `20270510170000`, not applied yet. Contract: `docs/plans/2027-01-02-quick-delivery-confirmed-price-CONTRACT.md`. Proof: `scripts/smoke/prove-quick-delivery-confirmed-price-real-schema.mjs`, invented data only.
