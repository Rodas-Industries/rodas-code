---
name: packaging-review
description: Inspect an installable package for missing runtime files and development leakage.
---

Read the package include rules and trace runtime imports and resource lookups from each executable entry point. Inspect the actual generated archive or packaged directory, not only configuration. Confirm bundled workflows, licenses, and required child-process files are present. Check that credentials, saved sessions, local caches, and unnecessary build tools are excluded. Test install or launch from an isolated directory and verify aliases and uninstall behavior where applicable.

