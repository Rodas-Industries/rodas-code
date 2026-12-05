---
name: code-review
description: Review code changes for actionable bugs, regressions, and missing validation when the user requests a review.
---

Inspect the requested changes and the surrounding callers before judging behavior. Check repository instructions and relevant tests. Prioritize reproducible correctness issues, permission boundaries, data loss, and compatibility regressions. Explain each finding with its trigger, effect, file location, and a concrete fix. Separate verified failures from suspicions. If no actionable findings remain, say so and identify meaningful verification limits. A review request alone does not authorize editing files.
