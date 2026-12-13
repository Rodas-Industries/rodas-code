---
name: security-testing
description: Test authorization, traversal, secret exposure, and untrusted input boundaries.
---

Use synthetic secrets and isolated fixtures. Exercise denied actions, path escapes, symlinks, malformed structured input, and log redaction at actual trust boundaries. Verify denial causes no mutation. Keep tests proportional to the requested change and do not probe external systems without authorization.
