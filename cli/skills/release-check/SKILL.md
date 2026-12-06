---
name: release-check
description: Prepare an explicitly requested release and verify artifact consistency.
---

Inspect the release workflow and updater’s expected asset names before changing versions or packaging. Keep package metadata, runtime constants, and lockfile roots aligned. Confirm the tag matches the commit containing the fixes. Run required checks and inspect the built archive or installer for required runtime resources. Generate checksums when the workflow expects them. Report exactly which artifacts were built and tested. Publishing or moving a remote tag requires authorization for that external action.

