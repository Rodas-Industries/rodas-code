---
name: skill-creator
description: Create reusable Rodas skills with precise discovery metadata and focused workflows.
---

Identify the recurring task and decisions the skill should change. Choose a lowercase hyphenated name and a specific description describing when it applies. Keep instructions focused on non-obvious constraints, verification, and stopping conditions. Avoid generic advice, copied manuals, unnecessary files, and rules inferred from a single incident. Skills must preserve user scope and permissions. Use create_skill with name, description, and instructions; it requests approval unless full access is enabled. Existing skills are never overwritten by this tool. Inspect the result with load_skill and verify metadata and instructions. Do not embed credentials or assume scripts are authorized.
