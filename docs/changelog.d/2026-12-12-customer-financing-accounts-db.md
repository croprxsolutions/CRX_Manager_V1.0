## 2026-12-12 - Add restricted customer financing account storage

Customer Setup can store one CFA, John Deere Financial, and DLL account number per customer. The database keeps them separate from ordinary customer reads and records which staff member changed the financing details. Recovery uses the encrypted weekly dump. The general in-app snapshot leaves the lender numbers out.
