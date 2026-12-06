---
name: bug-triage
description: Investigate a reproducible defect and narrow its cause before editing.
---

Capture the trigger, observed result, expected result, and environment differences. Follow the first incorrect state backward to its source. Use logs or a minimal local fixture to distinguish an upstream failure from presentation or persistence errors. Change one causal variable at a time. Preserve useful failure evidence without recording credentials. Fix the cause at its owning layer, then repeat the original reproduction and test the nearest related boundary. Explain which evidence supports the diagnosis.

