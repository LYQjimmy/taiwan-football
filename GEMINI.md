# Gemini project context

Read README.md, AGENTS.md and docs/cross-platform-development.md for shared rules.

Use gemini-test only after the target repository and branch are visibly verified. If AI Studio lacks a reliable branch selector, use the isolated sandbox or ZIP/patch plan; do not test a push to main.

Preserve the existing Cloudflare Workers/D1 architecture. A preview failure is not permission to switch to Firebase, replace the framework, create another Sites project or deploy to Cloud Run.

Return the changed-file diff, commit and local test results for Codex handoff. Production secrets and data are unnecessary for mock tests and must stay out of AI Studio and GitHub.
