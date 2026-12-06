---
name: ui-animation
description: Add restrained motion and activity feedback to an existing interface.
---

Identify what the motion communicates: progress, state transition, spatial relationship, or acknowledgement. Show activity promptly without inventing a completion percentage. Use opacity and transforms when suitable and avoid layout-heavy loops. Respect reduced-motion settings and pause work when the animated element is removed. Ensure status remains understandable without motion or color. Test delayed responses, cancellation, completion, reconnect, and repeated starts so stale animations or timers do not survive their owning task.

