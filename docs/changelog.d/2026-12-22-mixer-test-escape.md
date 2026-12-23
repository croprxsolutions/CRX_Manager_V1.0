## 2026-12-22 - The Mixer Tablet dialog test waits until the dialog can hear Escape

A Mixer Tablet unit test sometimes failed in CI and held up unrelated PRs (#4481). It pressed Escape as soon as the dialog was on the page, which can be just before the dialog starts listening. It now waits for focus to move into the dialog first. Tests only; nothing in the app changes.
