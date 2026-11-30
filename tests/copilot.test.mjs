import assert from "node:assert/strict"
import test from "node:test"
import { buildCopilotArgs, createPrompt } from "../dist/copilot.js"
import { buildRunnerArguments } from "../dist/jobs.js"

test("review jobs pass user focus as a single prompt argument and stay read-only", () => {
  const focus = 'check this; "do not split"'
  const prompt = createPrompt("review", "C:\\work\\repo", focus)
  const args = buildCopilotArgs("review", prompt)

  assert.equal(args[args.indexOf("--prompt") + 1], prompt)
  assert.ok(args.includes("--allow-tool=read"))
  assert.ok(args.includes("--allow-tool=shell(git diff)"))
  assert.ok(!args.includes("--allow-tool=write"))
  assert.ok(!args.some((arg) => arg === "--allow-all-tools" || arg === "--yolo"))
  assert.match(prompt, /Do not edit files/)
})

test("adversarial review asks for evidenced risks without granting write permission", () => {
  const prompt = createPrompt("adversarial-review", "C:\\work\\repo", "challenge cache invalidation")
  const args = buildCopilotArgs("adversarial-review", prompt)

  assert.match(prompt, /Do not edit files/)
  assert.match(prompt, /Do not invent findings without evidence/)
  assert.ok(!args.includes("--allow-tool=write"))
})

test("task jobs can edit and test but deny destructive or remote git actions", () => {
  const args = buildCopilotArgs("task", "fix the failing test")

  assert.ok(args.includes("--allow-tool=write"))
  assert.ok(args.includes("--allow-tool=shell(npm test)"))
  assert.ok(args.includes("--deny-tool=shell(git push)"))
  assert.ok(args.includes("--deny-tool=shell(git reset)"))
  assert.ok(!args.includes("--allow-all-tools"))
  assert.ok(!args.includes("--allow-all-paths"))
  assert.ok(!args.includes("--allow-all-urls"))
})

test("runner builds the task prompt exactly once", () => {
  const args = buildRunnerArguments({
    kind: "task",
    cwd: "C:\\work\\repo",
    request: "fix the cache invalidation bug",
  })
  const prompt = args[args.indexOf("--prompt") + 1]

  assert.match(prompt, /Task: fix the cache invalidation bug/)
  assert.equal((prompt.match(/Investigate the requested problem/g) ?? []).length, 1)
})
