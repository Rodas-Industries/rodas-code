---
name: sql-review
description: Review a query or schema change for correctness and observed query cost.
---

Trace the intended result set and check join cardinality, null behavior, grouping, and ordering. Use bound parameters for values and validate any dynamic identifiers. Examine an execution plan with representative data when performance is the issue. Propose indexes from actual predicates and access patterns, accounting for write cost. Verify empty, duplicate, and boundary rows. Preserve transaction semantics and avoid replacing a correctness issue with a superficially faster query.

