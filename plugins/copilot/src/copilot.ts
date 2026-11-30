import type { JobKind } from "./jobs.js"

const REVIEW_TOOL_RULES = [
  "read",
  "shell(git status)",
  "shell(git diff)",
  "shell(git show)",
  "shell(git log)",
  "shell(git branch)",
]

const TASK_TOOL_RULES = [
  ...REVIEW_TOOL_RULES,
  "write",
  "shell(npm test)",
  "shell(npm run)",
  "shell(pnpm test)",
  "shell(pnpm run)",
  "shell(yarn test)",
  "shell(yarn run)",
  "shell(bun test)",
  "shell(bun run)",
  "shell(node --test)",
  "shell(pytest)",
  "shell(python -m)",
  "shell(go test)",
  "shell(cargo test)",
  "shell(dotnet test)",
  "shell(mvn test)",
  "shell(gradle test)",
  "shell(make test)",
]

const TASK_DENY_RULES = [
  "shell(git push)",
  "shell(git commit)",
  "shell(git reset)",
  "shell(git clean)",
  "shell(git restore)",
  "shell(git stash)",
  "shell(git rm)",
  "shell(git checkout)",
  "shell(git switch)",
  "shell(git merge)",
  "shell(git rebase)",
  "shell(git tag)",
]

export function buildCopilotArgs(kind: JobKind, prompt: string): string[] {
  const rules = kind === "task" ? TASK_TOOL_RULES : REVIEW_TOOL_RULES
  const args = [
    "--prompt",
    prompt,
    "--silent",
    "--no-color",
    "--no-ask-user",
    "--output-format",
    "text",
    "--disable-builtin-mcps",
    ...rules.map((rule) => `--allow-tool=${rule}`),
  ]

  if (kind === "task") {
    args.push(...TASK_DENY_RULES.map((rule) => `--deny-tool=${rule}`))
  }

  return args
}

export function normalizeBaseRef(baseRef?: string): string | undefined {
  if (baseRef === undefined) return undefined

  const value = baseRef.trim()
  if (!/^[A-Za-z0-9][A-Za-z0-9._/~^@{}:-]*$/.test(value)) {
    throw new Error("Provide a valid Git base ref.")
  }
  return value
}

export function createPrompt(
  kind: JobKind,
  cwd: string,
  request: string,
  baseRef?: string,
): string {
  const workspace = `Work only in the current workspace: ${cwd}.`

  if (kind === "review") {
    const base = normalizeBaseRef(baseRef)
    return [
      base
        ? `Review committed changes against base ref ${base}. Inspect the ${base}...HEAD diff.`
        : "Review all staged, unstaged, and untracked changes in this repository.",
      base ? "Do not include staged, unstaged, or untracked changes." : "",
      "Inspect relevant surrounding code and report only actionable findings.",
      "For each finding include severity, file and line, evidence, and a concise fix.",
      "Do not edit files, run mutating commands, or make changes.",
      request ? `Review focus: ${request}` : "",
      workspace,
    ]
      .filter(Boolean)
      .join("\n\n")
  }

  if (kind === "adversarial-review") {
    const base = normalizeBaseRef(baseRef)
    return [
      base
        ? `Perform an adversarial, read-only review of committed changes against base ref ${base}. Inspect the ${base}...HEAD diff.`
        : "Perform an adversarial, read-only review of all staged, unstaged, and untracked changes.",
      base ? "Do not include staged, unstaged, or untracked changes." : "",
      "Challenge design assumptions and look for subtle correctness, compatibility, security, and operational risks.",
      "Trace important invariants and edge cases through surrounding code; distinguish proven issues from hypotheses.",
      "For each finding include severity, file and line, concrete evidence, why it matters, and a practical mitigation.",
      "Do not edit files or make changes. Do not invent findings without evidence.",
      request ? `Adversarial focus: ${request}` : "",
      workspace,
    ]
      .filter(Boolean)
      .join("\n\n")
  }

  return [
    "Investigate the requested problem and implement a focused fix in the current workspace.",
    "Inspect the existing code and relevant tests first. Preserve unrelated user changes.",
    "Run the most relevant available tests and report what changed, what you ran, and any remaining uncertainty.",
    "Do not commit, push, discard, or overwrite unrelated work. Do not access paths outside the workspace.",
    `Task: ${request}`,
    workspace,
  ].join("\n\n")
}
