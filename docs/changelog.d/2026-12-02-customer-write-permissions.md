## 2026-12-02 - Customer writes follow Page Access

- #2976. Hiding Customers blocks writes to customer records, contacts, addresses, documents, facts and external identities. Active admins retain access. Customer reads stay available, and Call Lists can still log interactions.
- #2971. Active Office staff with Customers access can create, import and edit customers, including contacts and crops. New Office customers start active and without an assigned salesperson. Office staff may change payment terms and finance charge settings, like admins and sales reps (Mason 2026-12-02).
- #2972. A crop toggle checks the version shown on the screen. When the list changes, the app refreshes it and offers a retry. A second consecutive zero-row write on the same crop shows an access message. Unsaved form edits stay on screen.
- Old cached app bundles can still overwrite newer crops because the database does not require a version check on crop updates.
- The disposable real-schema prover is ready to run in a Docker-enabled checkout.
