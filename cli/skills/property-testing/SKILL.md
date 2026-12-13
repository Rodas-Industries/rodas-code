---
name: property-testing
description: Test invariants across generated inputs for parsers, serializers, and state transitions.
---

Identify invariants and valid input domains before choosing a generator. Check round trips, ordering, idempotence, and preservation where those properties actually hold. Include invalid inputs separately. Record seeds and shrink failures into small regressions. Use the existing property-test library; do not add dependencies without need.
