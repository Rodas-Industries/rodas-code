---
name: dom-debugging
description: Diagnose browser interaction bugs using the actual DOM and event flow.
---

Reproduce the exact pointer or keyboard sequence and inspect the active element, event target, propagation path, and relevant layout measurements. Distinguish a state bug from an overlay intercepting input or a CSS constraint. Check default browser behavior before adding preventDefault or global listeners. For scroll bugs, track user intent separately from resize and content events. Build a controlled interaction test and verify cleanup, focus restoration, and the alternate event order that originally exposed the issue.

