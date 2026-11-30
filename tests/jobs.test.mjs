import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { spawn, spawnSync } from "node:child_process"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import {
  cancelJob,
  getJob,
  getProjectStateDirectory,
  readJobOutput,
  startJob,
} from "../plugins/copilot/dist/jobs.js"

test("background worker failure is persisted and readable by job ID", async () => {
  const worktree = await mkdtemp(join(tmpdir(), "opencode-copilot-worktree-"))
  const oldCliPath = process.env.COPILOT_CLI_PATH
  const missingCliPath = `copilot-cli-that-does-not-exist-${Date.now()}`

  process.env.COPILOT_CLI_PATH = missingCliPath
  try {
    const started = await startJob("review", worktree, worktree, "", "origin/main")
    const request = JSON.parse(
      await readFile(
        join(getProjectStateDirectory(worktree), started.id, "request.json"),
        "utf8",
      ),
    )
    assert.equal(request.baseRef, "origin/main")
    let completed = null

    for (let attempt = 0; attempt < 100; attempt += 1) {
      completed = await getJob(worktree, started.id)
      if (completed?.status === "failed") break
      await new Promise((resolve) => setTimeout(resolve, 50))
    }

    assert.equal(completed?.status, "failed")
    const output = await readJobOutput(worktree, started.id)
    assert.match(output, /Job .*review.*failed/)
    assert.match(output, /Error:/)
  } finally {
    if (oldCliPath === undefined) delete process.env.COPILOT_CLI_PATH
    else process.env.COPILOT_CLI_PATH = oldCliPath
    await rm(getProjectStateDirectory(worktree), { recursive: true, force: true })
    await rm(worktree, { recursive: true, force: true })
  }
})

test("cancelling a running job terminates its detached worker process", async () => {
  const worktree = await mkdtemp(join(tmpdir(), "opencode-copilot-worktree-"))
  const id = randomUUID()
  const directory = join(getProjectStateDirectory(worktree), id)
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
    detached: true,
    stdio: "ignore",
    windowsHide: true,
  })

  try {
    const pid = await new Promise((resolve, reject) => {
      child.once("error", reject)
      child.once("spawn", () => resolve(child.pid))
    })
    child.unref()
    await mkdir(directory, { recursive: true })
    const now = new Date().toISOString()
    await writeFile(
      join(directory, "job.json"),
      JSON.stringify({
        id,
        kind: "task",
        status: "running",
        createdAt: now,
        updatedAt: now,
        cwd: worktree,
        workerPid: pid,
      }),
    )

    const cancelled = await cancelJob(worktree, id)
    assert.equal(cancelled?.status, "cancelled")
  } finally {
    if (child.pid && process.platform === "win32") {
      spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
        stdio: "ignore",
        windowsHide: true,
      })
    } else if (child.pid) {
      try {
        process.kill(-child.pid, "SIGTERM")
      } catch (error) {
        if (!(error instanceof Error && "code" in error && error.code === "ESRCH")) {
          throw error
        }
      }
    }
    await rm(getProjectStateDirectory(worktree), { recursive: true, force: true })
    await rm(worktree, { recursive: true, force: true })
  }
})
