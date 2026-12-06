---
name: electron-bridge
description: Implement or review Electron IPC and packaged runtime boundaries.
---

Keep renderer access behind a small preload API with named operations and validated arguments. Inspect sender identity checks and ensure remote content cannot gain Node access. Keep secrets in the main process and omit them from public state and logs. Verify file and module resolution both in source mode and inside an asar package. Child Node processes may require a different executable mode under Electron. Test the packaged artifact, including restart, daemon reconnect, and renderer teardown.

