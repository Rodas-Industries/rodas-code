---
name: api-design
description: Design or revise a service contract with explicit validation and compatibility.
---

Describe consumers, request and response shapes, errors, and state transitions before implementing the handler. Validate fields before mutation and define handling for unknown or duplicate inputs. Separate public data from secrets and internal transport objects. For retries, specify which operations are safe to repeat and how duplicate writes are prevented. Preserve established contracts unless the user requested a breaking change. Verify successful, malformed, unauthorized, and interrupted requests using isolated fixtures.

