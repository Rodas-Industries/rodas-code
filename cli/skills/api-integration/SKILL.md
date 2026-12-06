---
name: api-integration
description: Integrate a remote API using the project’s existing transport and credential flow.
---

Inspect the existing client and authoritative provider contract for the exact endpoint being used. Keep endpoint construction, authentication, protocol translation, and retry policy separate. Avoid logging authorization headers or full secret-bearing payloads. Validate error and empty-response handling as well as success. Use a local mock to assert actual outgoing fields, including whether optional fields must be omitted. Add cancellation and bounded timeouts where the transport supports them; preserve the original error when recovery fails.

