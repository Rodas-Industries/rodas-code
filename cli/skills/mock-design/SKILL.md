---
name: mock-design
description: Choose test doubles that preserve realistic boundaries and failure behavior.
---

Mock the narrow external boundary rather than internal implementation. Include malformed responses, delays, cancellation, and cleanup when relevant. Avoid mocks that repeat production logic. Use a real local fixture service when transport behavior is the subject of the test.
