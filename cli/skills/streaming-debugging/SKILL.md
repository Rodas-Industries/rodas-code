---
name: streaming-debugging
description: Diagnose partial, duplicated, delayed, or truncated streamed output.
---

Trace the stream from transport bytes through decoding, event parsing, state updates, and rendering. Test fragmented UTF-8, split delimiters, multiple events per chunk, final buffered bytes, and completion events. Distinguish cumulative snapshots from deltas and use sequence identifiers when replay is possible. Ensure cancellation releases readers and timers. Keep saved final output complete even when the visible preview is bounded. Verify reconnect and provider errors without issuing a duplicate inference request.

