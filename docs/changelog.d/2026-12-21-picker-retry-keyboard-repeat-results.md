## 2026-12-21 — Record picker: Retry works from the keyboard, and earlier results no longer flash back

Fixed both logged follow-ups for the shared record picker (`RecordSearchPicker`) and removed their entries from `docs/manual/known-issues.d/`.

- **Retry from the keyboard.** When a search fails, Tab from the search box now moves to Retry and the list stays open. Tab from Retry continues to the next control (staying inside a dialog, like the dialog's own focus trap), Shift+Tab returns to the box, and Escape closes the list and returns to the box. Pressing Enter on Retry searches again and gives focus back to the box without selecting its text. When nothing failed, Tab behaves exactly as before.
- **Returning to earlier text.** Typing the same text, other text, then the same text again inside the 200 ms wait no longer shows that text's earlier options or error while the new search is pending; the list says "Searching..." until the latest search answers. A search that is cancelled by closing a browse-on-focus list no longer leaves "searching" switched on.

Proof: new tests in `src/components/ui/RecordSearchPicker.test.tsx` (seven of eight fail on the old code). Also driven with real Tab, Shift+Tab, Enter and Escape key presses in Chrome against the real picker on a throwaway local page (inside a dialog). Not verified: screen readers.
