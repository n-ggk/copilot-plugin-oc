import assert from "node:assert/strict"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import CopilotPlugin from "../plugins/copilot/dist/plugin.js"
import { getProjectStateDirectory } from "../plugins/copilot/dist/jobs.js"

test("plugin registers the six slash-command tools", async () => {
  const hooks = await CopilotPlugin.server({
    directory: process.cwd(),
    worktree: process.cwd(),
  })

  assert.deepEqual(Object.keys(hooks.tool).sort(), [
    "copilot_adversarial_review",
    "copilot_cancel",
    "copilot_result",
    "copilot_review",
    "copilot_status",
    "copilot_task",
  ])
})

test("plugin exports V2 registration and retains its V1 server adapter", async () => {
  assert.equal(CopilotPlugin.id, "opencode-copilot-plugin")
  assert.equal(typeof CopilotPlugin.setup, "function")
  assert.equal(typeof CopilotPlugin.server, "function")

  const worktree = await mkdtemp(join(tmpdir(), "opencode-copilot-v2-"))
  try {
    const registered = []
    await CopilotPlugin.setup({
      tool: {
        async transform(edit) {
          edit({ add: (definition) => registered.push(definition) })
        },
      },
    })

    assert.deepEqual(
      registered.map(({ name }) => name).sort(),
      [
        "copilot_adversarial_review",
        "copilot_cancel",
        "copilot_result",
        "copilot_review",
        "copilot_status",
        "copilot_task",
      ],
    )

    const status = registered.find(({ name }) => name === "copilot_status")
    const review = registered.find(({ name }) => name === "copilot_review")
    assert.equal(status.options.codemode, false)
    assert.equal(review.input.properties.baseRef.type, "string")
    assert.deepEqual(
      await status.execute({}, { directory: worktree }),
      { content: "No Copilot jobs have been started for this workspace." },
    )
    assert.deepEqual(
      await status.execute(
        { jobId: "00000000-0000-4000-8000-000000000000" },
        {},
      ),
      {
        content:
          "No Copilot job found for ID 00000000-0000-4000-8000-000000000000.",
      },
    )
  } finally {
    await rm(getProjectStateDirectory(worktree), { recursive: true, force: true })
    await rm(worktree, { recursive: true, force: true })
  }
})

test("review tool starts a job that status and result tools can observe", async () => {
  const worktree = await mkdtemp(join(tmpdir(), "opencode-copilot-plugin-"))
  const previousCliPath = process.env.COPILOT_CLI_PATH
  const missingCliPath = `copilot-plugin-test-missing-cli-${Date.now()}`
  process.env.COPILOT_CLI_PATH = missingCliPath

  try {
    const hooks = await CopilotPlugin.server({ directory: worktree, worktree })
    const started = await hooks.tool.copilot_review.execute({ focus: "test focus" })
    const jobId = started.match(/Job ID: ([\w-]+)/)?.[1]
    assert.ok(jobId)

    let status = ""
    for (let attempt = 0; attempt < 100; attempt += 1) {
      status = await hooks.tool.copilot_status.execute({ jobId })
      if (/\breview\s+failed\b/.test(status)) break
      await new Promise((resolve) => setTimeout(resolve, 50))
    }

    assert.match(status, new RegExp(`${jobId}\\s+review\\s+failed`))

    const result = await hooks.tool.copilot_result.execute({ jobId })
    assert.match(result, new RegExp(`Job ${jobId} \\(review\\) — failed`))
    assert.match(result, /Error:/)
  } finally {
    if (previousCliPath === undefined) delete process.env.COPILOT_CLI_PATH
    else process.env.COPILOT_CLI_PATH = previousCliPath
    await rm(getProjectStateDirectory(worktree), { recursive: true, force: true })
    await rm(worktree, { recursive: true, force: true })
  }
})
