## 2026-12-15 - Prepare Gemini for staging review requests

Keep Gemini quiet when a pull request opens, including drafts. The pilot is
advisory and leaves the existing reviewers and merge requirements in place.
Verify that the settings apply on both `main` and `staging` before activation.
Any automated requester must independently check that a pull request is
open, ready and targeting `staging`. This configuration sends no requests.

The staging readiness report links Gemini feedback and distinguishes a
request from a review of the latest commit. Agents must investigate findings
and show evidence before merging. No Gemini response is required.
Include low-severity findings and skip cosmetic preferences.
