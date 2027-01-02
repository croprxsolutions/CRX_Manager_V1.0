## 2026-12-22 - Remainders follow-up results and links match the signed-in person

On Remainders, a follow-up that finishes after its starter has signed out no longer shows its result to the next person who signs in on the same tab. The starter still sees it if they are the one signed in. Customer names and order numbers are links only for people who can open those pages, and plain text otherwise (#3584). Screen only: what a follow-up saves is unchanged. Tests: `src/pages/DeliveryRemainders.test.tsx`.
