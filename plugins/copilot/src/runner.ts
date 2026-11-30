import { spawn } from "node:child_process"
import { closeSync, openSync } from "node:fs"
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import {
  buildRunnerArguments,
  getRunnerOutputPath,
  getRunnerRecord,
  getRunnerRequestPath,
  updateRunnerRecord,
} from "./jobs.js"
import type { JobKind } from "./jobs-types.js"

interface RunnerRequest {
  kind: JobKind
  cwd: string
  request: string
  baseRef?: string
}

function validateRequest(value: unknown): RunnerRequest {
  if (!value || typeof value !== "object") {
    throw new Error("Job request is not a JSON object.")
  }

  const request = value as Partial<RunnerRequest>
  if (
    (request.kind !== "review" &&
      request.kind !== "adversarial-review" &&
      request.kind !== "task") ||
    typeof request.cwd !== "string" ||
    typeof request.request !== "string" ||
    (request.baseRef !== undefined && typeof request.baseRef !== "string")
  ) {
    throw new Error("Job request has invalid fields.")
  }

  return request as RunnerRequest
}

async function run(directory: string): Promise<void> {
  const request = validateRequest(
    JSON.parse(await readFile(getRunnerRequestPath(directory), "utf8")) as unknown,
  )
  const record = await getRunnerRecord(directory)
  if (!record) throw new Error("Job record is missing.")
  if (record.status === "cancelled") return

  await updateRunnerRecord(directory, (current) => ({
    ...current,
    status: "running",
    workerPid: process.pid,
    updatedAt: new Date().toISOString(),
  }))

  const outputPath = getRunnerOutputPath(directory)
  const outputFd = openSync(outputPath, "a")
  const cliPath = process.env.COPILOT_CLI_PATH?.trim() || "copilot"
  const child = spawn(cliPath, buildRunnerArguments(request), {
    cwd: request.cwd,
    detached: false,
    stdio: ["ignore", outputFd, outputFd],
    windowsHide: true,
  })

  let launchError: Error | undefined
  child.once("error", (error) => {
    launchError = error
  })

  const result = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
    (resolvePromise) => {
      child.once("close", (code, signal) => resolvePromise({ code, signal }))
    },
  )
  closeSync(outputFd)

  const latest = await getRunnerRecord(directory)
  if (!latest) throw new Error("Job record disappeared after Copilot exited.")
  if (latest.status === "cancelled") return

  await updateRunnerRecord(directory, (current) => ({
    ...current,
    status: launchError || result.code !== 0 ? "failed" : "completed",
    exitCode: result.code,
    signal: result.signal,
    updatedAt: new Date().toISOString(),
    ...(launchError ? { error: launchError.message } : {}),
  }))
}

async function main(): Promise<void> {
  const directory = process.argv[2]
  if (!directory) throw new Error("Missing job directory.")

  try {
    await run(directory)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    const record = await getRunnerRecord(directory)
    if (record && record.status !== "cancelled") {
      await updateRunnerRecord(directory, (current) => ({
        ...current,
        status: "failed",
        updatedAt: new Date().toISOString(),
        error: message,
      }))
    }
    process.exitCode = 1
  }
}

void main()
