import { createHash, randomUUID } from "node:crypto"
import { spawn, spawnSync } from "node:child_process"
import { mkdir, readFile, readdir, rename, writeFile } from "node:fs/promises"
import { homedir } from "node:os"
import { join, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import type { JobKind } from "./jobs-types.js"
import { buildCopilotArgs, createPrompt, normalizeBaseRef } from "./copilot.js"

export type JobStatus = "queued" | "running" | "completed" | "failed" | "cancelled"
export type { JobKind } from "./jobs-types.js"

export interface JobRecord {
  id: string
  kind: JobKind
  status: JobStatus
  createdAt: string
  updatedAt: string
  cwd: string
  workerPid?: number
  exitCode?: number | null
  signal?: string | null
  error?: string
}

interface JobRequest {
  kind: JobKind
  cwd: string
  request: string
  baseRef?: string
}

const JOB_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const RUNNER_PATH = fileURLToPath(new URL("./runner.js", import.meta.url))
const TERMINAL_STATUSES = new Set<JobStatus>(["completed", "failed", "cancelled"])

export function getProjectStateDirectory(worktree: string): string {
  const key = createHash("sha256").update(resolve(worktree)).digest("hex").slice(0, 24)
  return join(homedir(), ".opencode", "copilot-plugin", key)
}

function jobDirectory(root: string, id: string): string {
  if (!JOB_ID_PATTERN.test(id)) {
    throw new Error("Invalid job ID; expected a UUID.")
  }
  return join(root, id)
}

function statePath(directory: string): string {
  return join(directory, "job.json")
}

async function writeRecord(directory: string, record: JobRecord): Promise<void> {
  const temporary = join(directory, `job-${randomUUID()}.tmp`)
  await writeFile(temporary, JSON.stringify(record, null, 2), "utf8")
  await rename(temporary, statePath(directory))
}

async function readRecord(directory: string): Promise<JobRecord | null> {
  try {
    const raw = await readFile(statePath(directory), "utf8")
    return JSON.parse(raw) as JobRecord
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") return null
    throw error
  }
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error
}

async function readJob(root: string, id: string): Promise<{ directory: string; record: JobRecord } | null> {
  const directory = jobDirectory(root, id)
  const record = await readRecord(directory)
  return record ? { directory, record } : null
}

async function updateRecord(
  directory: string,
  change: (record: JobRecord) => JobRecord,
): Promise<JobRecord> {
  const current = await readRecord(directory)
  if (!current) throw new Error("Job record is missing.")
  const updated = change(current)
  await writeRecord(directory, updated)
  return updated
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    if (isNodeError(error) && error.code === "ESRCH") return false
    if (isNodeError(error) && error.code === "EPERM") return true
    throw error
  }
}

async function reconcileJob(directory: string, record: JobRecord): Promise<JobRecord> {
  if ((record.status !== "running" && record.status !== "queued") || !record.workerPid) return record
  if (isProcessAlive(record.workerPid)) return record

  const latest = await readRecord(directory)
  if (!latest || TERMINAL_STATUSES.has(latest.status) || latest.workerPid !== record.workerPid) {
    return latest ?? record
  }

  return updateRecord(directory, (current) => ({
    ...current,
    status: "failed",
    updatedAt: new Date().toISOString(),
    error: "The Copilot worker exited before recording a final result.",
  }))
}

function launchCopilotRunner(directory: string, cwd: string): Promise<number> {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(process.execPath, [RUNNER_PATH, directory], {
      cwd,
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    })

    child.once("error", rejectPromise)
    child.once("spawn", () => {
      if (!child.pid) {
        rejectPromise(new Error("Copilot worker did not report a process ID."))
        return
      }
      child.unref()
      resolvePromise(child.pid)
    })
  })
}

export async function startJob(
  kind: JobKind,
  worktree: string,
  cwd: string,
  request: string,
  baseRef?: string,
): Promise<JobRecord> {
  const normalizedBaseRef = normalizeBaseRef(baseRef)
  const root = getProjectStateDirectory(worktree)
  const id = randomUUID()
  const directory = jobDirectory(root, id)
  const projectDirectory = resolve(cwd)
  await mkdir(directory, { recursive: true })

  const record: JobRecord = {
    id,
    kind,
    status: "queued",
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    cwd: projectDirectory,
  }

  await writeRecord(directory, record)
  const jobRequest: JobRequest = {
    kind,
    cwd: projectDirectory,
    request,
    ...(normalizedBaseRef ? { baseRef: normalizedBaseRef } : {}),
  }
  await writeFile(join(directory, "request.json"), JSON.stringify(jobRequest), "utf8")

  try {
    const workerPid = await launchCopilotRunner(directory, projectDirectory)
    return await updateRecord(directory, (current) => ({
      ...current,
      workerPid,
      updatedAt: new Date().toISOString(),
    }))
  } catch (error) {
    await updateRecord(directory, (current) => ({
      ...current,
      status: "failed",
      updatedAt: new Date().toISOString(),
      error: error instanceof Error ? error.message : String(error),
    }))
    throw error
  }
}

export async function getJob(worktree: string, id: string): Promise<JobRecord | null> {
  const root = getProjectStateDirectory(worktree)
  const found = await readJob(root, id)
  if (!found) return null
  const record = await reconcileJob(found.directory, found.record)
  return record
}

export async function listJobs(worktree: string): Promise<JobRecord[]> {
  const root = getProjectStateDirectory(worktree)
  let names: string[]
  try {
    names = await readdir(root)
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") return []
    throw error
  }

  const jobs = await Promise.all(
    names
      .filter((name) => JOB_ID_PATTERN.test(name))
      .map(async (id) => {
        const found = await readJob(root, id)
        if (!found) return null
        return reconcileJob(found.directory, found.record)
      }),
  )

  return jobs
    .filter((job): job is JobRecord => job !== null)
    .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
}

async function readTextIfPresent(path: string): Promise<string> {
  try {
    return await readFile(path, "utf8")
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") return ""
    throw error
  }
}

export async function readJobOutput(worktree: string, id: string): Promise<string | null> {
  const root = getProjectStateDirectory(worktree)
  const found = await readJob(root, id)
  if (!found) return null

  const record = await reconcileJob(found.directory, found.record)
  const output = await readTextIfPresent(join(found.directory, "output.txt"))
  const details = [
    `Job ${record.id} (${record.kind}) — ${record.status}`,
    record.error ? `Error: ${record.error}` : "",
    output ? `\n${output}` : "\nNo output has been recorded yet.",
  ]
    .filter(Boolean)
    .join("\n")

  const maxLength = 100_000
  return details.length > maxLength
    ? `${details.slice(0, maxLength)}\n\n[Output truncated at ${maxLength} characters.]`
    : details
}

async function terminateWorker(pid: number): Promise<void> {
  if (process.platform === "win32") {
    const result = spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], {
      encoding: "utf8",
      windowsHide: true,
    })
    if (result.error) throw result.error
    if (result.status !== 0 && isProcessAlive(pid)) {
      throw new Error(result.stderr.trim() || `Could not terminate Copilot worker ${pid}.`)
    }
    return
  }

  try {
    process.kill(-pid, "SIGTERM")
  } catch (error) {
    if (!(isNodeError(error) && error.code === "ESRCH")) throw error
  }
}

export async function cancelJob(worktree: string, id: string): Promise<JobRecord | null> {
  const root = getProjectStateDirectory(worktree)
  const found = await readJob(root, id)
  if (!found) return null

  const current = await reconcileJob(found.directory, found.record)
  if (TERMINAL_STATUSES.has(current.status)) return current
  if (!current.workerPid) {
    throw new Error(`Job ${id} is not cancellable because its worker has not started yet.`)
  }

  await terminateWorker(current.workerPid)
  const latest = await readRecord(found.directory)
  if (!latest) throw new Error("Job record disappeared while cancelling the job.")
  if (TERMINAL_STATUSES.has(latest.status)) return latest

  return updateRecord(found.directory, (record) => ({
    ...record,
    status: "cancelled",
    updatedAt: new Date().toISOString(),
  }))
}

export function formatJob(record: JobRecord): string {
  const ageSeconds = Math.max(0, Math.floor((Date.now() - Date.parse(record.createdAt)) / 1000))
  return `${record.id}  ${record.kind}  ${record.status}  ${ageSeconds}s`
}

export function getRunnerRequestPath(directory: string): string {
  return join(directory, "request.json")
}

export function getRunnerOutputPath(directory: string): string {
  return join(directory, "output.txt")
}

export function getRunnerRecord(directory: string): Promise<JobRecord | null> {
  return readRecord(directory)
}

export function updateRunnerRecord(
  directory: string,
  change: (record: JobRecord) => JobRecord,
): Promise<JobRecord> {
  return updateRecord(directory, change)
}

export function buildRunnerArguments(request: JobRequest): string[] {
  return buildCopilotArgs(
    request.kind,
    createPrompt(request.kind, request.cwd, request.request, request.baseRef),
  )
}
