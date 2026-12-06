---
name: dependency-update
description: Update a dependency with compatibility and lockfile verification.
---

Inspect why the dependency is present, its direct callers, runtime support, and release notes for the intended version. Use the repository’s package manager and update the matching lockfile. Avoid unrelated upgrades or registry changes. Test the features that actually use the dependency, including packaging when native modules or runtime resolution are involved. Review install-script and permission changes. Record the old and new version and any remaining compatibility limitation.

