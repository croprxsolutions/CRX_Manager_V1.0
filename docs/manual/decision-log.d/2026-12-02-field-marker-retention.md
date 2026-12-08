## 2026-12-02 — Mason: keep removed fields' marker IDs and receipts forever

For #2541, Mason decided that removing a whole field permanently reserves every saved marker ID and keeps its original save receipt, including receipts for pins deleted earlier. A save-result lookup requires the original account and current field access. Once the field is removed, the lookup returns `unavailable`. Pin deletion still hard-deletes the pin.
