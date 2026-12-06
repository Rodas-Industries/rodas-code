---
name: terminal-ui
description: Improve an interactive terminal interface without corrupting input or output.
---

Inspect ownership of raw mode, key readers, resize listeners, cursor state, and redraw regions. Keep render operations bounded to the available rows and display widths, including graphemes and wide characters. Decode fragmented escape sequences without leaking them into the draft. Restore terminal state through normal exit and failure paths. Test small terminals, redirected output, repeated resize, bracketed paste, and interrupted prompts. Keep full conversation content available even when previews are compact.

