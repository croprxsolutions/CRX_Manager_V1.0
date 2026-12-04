# Customer Page Access behavior contract

Issue #2976 follows the KI-119 decision to enforce Page Access in the database. Source checked on `e31525329`; the next cached staging commit changes only prompt-file documentation.

- Active admins pass even with Customers in their denied list. An active sales rep can save only while Customers is enabled. Create still requires a rep to assign the customer to themselves. Office and applicator roles retain their existing permissions and `save_customer` errors. Issue #2971 owns the Office decision.
- `save_customer` reads the signed-in actor's current active profile after the existing actor and role checks. A denied save performs no writes and returns no cached receipt, even when the same request succeeded earlier. Existing row-version checks and retry behavior apply after authorization.
- The customer table checks Page Access on direct inserts and updates. Address and contact writers are confined to Customer screens. Call Lists reads contacts and saves to the interaction tables. Gate existing address and contact write policies with the same helper, preserving their role conditions. Contact deletion has no existing policy. Contact promotion uses those same policies through an invoker function.
- Keep customer and related reads available under their existing policies. Customer documents and facts are out of scope (follow-up). Other workflows' privileged saves keep their existing logic. The migration is compatible with the current app, and a forward migration can restore the prior bodies and policies without rewriting customer data.

Apply the checked-in baseline and migration chain to disposable PostgreSQL. Check the role and read results before and after the candidate, the permitted create and edit paths, no writes on denial, the address and contact write policies, and a successful retry becoming refused once Customers access is revoked. Test the shared error formatter separately for the Customers denial message.

Cold challenge: Claude (Opus) reviews the built change before the PR, since Codex wrote it.
