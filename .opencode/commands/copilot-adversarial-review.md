---
description: Challenge design choices and look for subtle risks with Copilot
argument-hint: '[--base <ref>] [focus]'
---

Call the `copilot_adversarial_review` tool once. If arguments include `--base <ref>`, pass the ref as `baseRef` and pass remaining text as `focus`; otherwise pass all arguments as `focus`. A base ref reviews committed changes in `<ref>...HEAD` and excludes working-tree changes. Do not edit files. Report the tool's returned text and the job ID.
