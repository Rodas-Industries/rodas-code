---
name: verify-changes
description: Choose and run meaningful verification for code changes when the user asks to test, check, or validate their work.
---

Read the repository's existing test and build instructions. Trace the changed behavior to the relevant checks; start with focused tests, then run required project checks. Investigate failures before changing code or expectations. Use isolated fixtures for external services when available. Report which commands actually ran, their outcomes, and material gaps. Follow the active permissions for shell commands and external actions. Do not equate passing syntax checks with working behavior.
