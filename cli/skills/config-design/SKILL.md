---
name: config-design
description: Add a setting with clear precedence, validation, and migration behavior.
---

Document precedence among invocation flags, environment, session state, and saved defaults. Distinguish an explicit override from an inherited value and preserve intentional false or zero values. Validate before persisting and avoid serializing runtime credentials. Define when changes apply to running work versus the next request. Test fresh configuration, older files, invalid values, and restart persistence. Keep UI labels and command help aligned with the actual behavior.

