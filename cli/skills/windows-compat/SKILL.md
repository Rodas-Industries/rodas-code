---
name: windows-compat
description: Fix Windows-specific path, process, quoting, and terminal behavior.
---

Reproduce using the actual Windows shell and distinguish PowerShell from cmd syntax. Account for short and long path aliases, case-insensitive filesystem identity, spaces, drive roots, and UNC paths. Use argument arrays where possible and avoid interpolating untrusted text into shell programs. Check executable shims and detached-process environment differences. Test with an isolated path containing spaces and include cleanup after process failure. Do not change global shell profiles to fix an application-local problem.

