import { tool, type Plugin } from "@opencode-ai/plugin"
import {
  cancelJob,
  formatJob,
  getJob,
  listJobs,
  readJobOutput,
  startJob,
} from "./jobs.js"

interface PluginWorkspace {
  directory: string
  worktree: string
}

interface V2ToolContext {
  directory?: string
  worktree?: string
}

interface V2StringSchema {
  type: "string"
  description?: string
  minLength?: number
}

interface V2ObjectSchema {
  type: "object"
  properties: Record<string, V2StringSchema>
  required?: string[]
}

interface V2ToolDefinition {
  name: string
  description: string
  input: V2ObjectSchema
  options: { codemode: false }
  execute(
    input: Record<string, unknown>,
    context: V2ToolContext,
  ): Promise<{ content: string }>
}

interface V2PluginContext {
  tool: {
    transform(
      edit: (editor: { add(definition: V2ToolDefinition): void }) => void,
    ): Promise<void>
  }
}

const descriptions = {
  review: "Start a read-only Copilot review of workspace changes, or committed changes against a Git base ref.",
  adversarialReview: "Start a read-only adversarial Copilot review of workspace or branch changes.",
  task: "Delegate an investigation or focused code fix to Copilot in the current workspace.",
  status: "Show recent Copilot jobs for this workspace, or inspect one job by ID.",
  result: "Read the current output and final result of a Copilot job.",
  cancel: "Cancel a queued or running Copilot job for this workspace.",
}

function requiredJobId(jobId: string): string {
  const value = jobId.trim()
  if (!value) throw new Error("Provide a job ID.")
  return value
}

function requiredInputString(input: Record<string, unknown>, key: string): string {
  const value = input[key]
  if (typeof value !== "string") throw new Error(`Provide a valid ${key}.`)
  return value
}

function optionalInputString(
  input: Record<string, unknown>,
  key: string,
): string | undefined {
  const value = input[key]
  if (value === undefined) return undefined
  if (typeof value !== "string") throw new Error(`Provide a valid ${key}.`)
  return value
}

function getV2Workspace(context: V2ToolContext): PluginWorkspace {
  const contextDirectory =
    typeof context.directory === "string" && context.directory.trim()
      ? context.directory
      : context.worktree
  const worktree =
    typeof context.worktree === "string" && context.worktree.trim()
      ? context.worktree
      : undefined
  // OpenCode 2.4.3 omits workspace paths from the V2 tool context.
  const directory = contextDirectory ?? process.cwd()
  return { directory, worktree: worktree ?? directory }
}

function taskMessage(jobId: string, kind: string): string {
  return `Started Copilot ${kind} in the background. Job ID: ${jobId}. Use /copilot-status ${jobId} to check progress and /copilot-result ${jobId} to read the final output.`
}

function createToolOperations({ directory, worktree }: PluginWorkspace) {
  return {
    async review(focus: string, baseRef?: string) {
      const job = await startJob("review", worktree, directory, focus, baseRef)
      return taskMessage(job.id, "review")
    },

    async adversarialReview(focus: string, baseRef?: string) {
      const job = await startJob("adversarial-review", worktree, directory, focus, baseRef)
      return taskMessage(job.id, "adversarial review")
    },

    async task(task: string) {
      const normalizedTask = task.trim()
      if (!normalizedTask) throw new Error("Provide a valid task.")
      const job = await startJob("task", worktree, directory, normalizedTask)
      return taskMessage(job.id, "task")
    },

    async status(jobId?: string) {
      if (jobId?.trim()) {
        const job = await getJob(worktree, requiredJobId(jobId))
        return job ? formatJob(job) : `No Copilot job found for ID ${jobId}.`
      }

      const jobs = await listJobs(worktree)
      if (!jobs.length) return "No Copilot jobs have been started for this workspace."
      return jobs.slice(0, 20).map(formatJob).join("\n")
    },

    async result(jobId: string) {
      const result = await readJobOutput(worktree, requiredJobId(jobId))
      return result ?? `No Copilot job found for ID ${jobId}.`
    },

    async cancel(jobId: string) {
      const job = await cancelJob(worktree, requiredJobId(jobId))
      if (!job) return `No Copilot job found for ID ${jobId}.`
      return job.status === "cancelled"
        ? `Cancelled Copilot job ${job.id}.`
        : `Copilot job ${job.id} is already ${job.status}.`
    },
  }
}

export const CopilotPlugin: Plugin = async ({ directory, worktree }) => {
  const operations = createToolOperations({ directory, worktree })
  return {
    tool: {
      copilot_review: tool({
        description: descriptions.review,
        args: {
          focus: tool.schema.string().optional().describe("Optional review focus"),
          baseRef: tool.schema.string().optional().describe("Optional Git base ref; reviews committed changes against baseRef...HEAD only"),
        },
        execute({ focus = "", baseRef }) {
          return operations.review(focus, baseRef)
        },
      }),

      copilot_adversarial_review: tool({
        description: descriptions.adversarialReview,
        args: {
          focus: tool.schema.string().optional().describe("Optional design choice, risk area, or review focus"),
          baseRef: tool.schema.string().optional().describe("Optional Git base ref; reviews committed changes against baseRef...HEAD only"),
        },
        execute({ focus = "", baseRef }) {
          return operations.adversarialReview(focus, baseRef)
        },
      }),

      copilot_task: tool({
        description: descriptions.task,
        args: {
          task: tool.schema.string().trim().min(1).describe("Problem to investigate or fix"),
        },
        execute({ task }) {
          return operations.task(task)
        },
      }),

      copilot_status: tool({
        description: descriptions.status,
        args: {
          jobId: tool.schema.string().optional().describe("Optional job UUID"),
        },
        execute({ jobId }) {
          return operations.status(jobId)
        },
      }),

      copilot_result: tool({
        description: descriptions.result,
        args: {
          jobId: tool.schema.string().trim().min(1).describe("Job UUID"),
        },
        execute({ jobId }) {
          return operations.result(jobId)
        },
      }),

      copilot_cancel: tool({
        description: descriptions.cancel,
        args: {
          jobId: tool.schema.string().trim().min(1).describe("Job UUID"),
        },
        execute({ jobId }) {
          return operations.cancel(jobId)
        },
      }),
    },
  }
}

async function setupV2(context: V2PluginContext): Promise<void> {
  await context.tool.transform((editor) => {
    editor.add({
      name: "copilot_review",
      description: descriptions.review,
      input: {
        type: "object",
        properties: {
          focus: { type: "string", description: "Optional review focus" },
          baseRef: {
            type: "string",
            description: "Optional Git base ref; reviews committed changes against baseRef...HEAD only",
          },
        },
      },
      options: { codemode: false },
      async execute(input, toolContext) {
        const operations = createToolOperations(getV2Workspace(toolContext))
        return {
          content: await operations.review(
            optionalInputString(input, "focus") ?? "",
            optionalInputString(input, "baseRef"),
          ),
        }
      },
    })

    editor.add({
      name: "copilot_adversarial_review",
      description: descriptions.adversarialReview,
      input: {
        type: "object",
        properties: {
          focus: {
            type: "string",
            description: "Optional design choice, risk area, or review focus",
          },
          baseRef: {
            type: "string",
            description: "Optional Git base ref; reviews committed changes against baseRef...HEAD only",
          },
        },
      },
      options: { codemode: false },
      async execute(input, toolContext) {
        const operations = createToolOperations(getV2Workspace(toolContext))
        return {
          content: await operations.adversarialReview(
            optionalInputString(input, "focus") ?? "",
            optionalInputString(input, "baseRef"),
          ),
        }
      },
    })

    editor.add({
      name: "copilot_task",
      description: descriptions.task,
      input: {
        type: "object",
        properties: {
          task: {
            type: "string",
            description: "Problem to investigate or fix",
            minLength: 1,
          },
        },
        required: ["task"],
      },
      options: { codemode: false },
      async execute(input, toolContext) {
        const operations = createToolOperations(getV2Workspace(toolContext))
        return {
          content: await operations.task(requiredInputString(input, "task")),
        }
      },
    })

    editor.add({
      name: "copilot_status",
      description: descriptions.status,
      input: {
        type: "object",
        properties: {
          jobId: { type: "string", description: "Optional job UUID" },
        },
      },
      options: { codemode: false },
      async execute(input, toolContext) {
        const operations = createToolOperations(getV2Workspace(toolContext))
        return {
          content: await operations.status(optionalInputString(input, "jobId")),
        }
      },
    })

    editor.add({
      name: "copilot_result",
      description: descriptions.result,
      input: {
        type: "object",
        properties: {
          jobId: { type: "string", description: "Job UUID", minLength: 1 },
        },
        required: ["jobId"],
      },
      options: { codemode: false },
      async execute(input, toolContext) {
        const operations = createToolOperations(getV2Workspace(toolContext))
        return {
          content: await operations.result(requiredInputString(input, "jobId")),
        }
      },
    })

    editor.add({
      name: "copilot_cancel",
      description: descriptions.cancel,
      input: {
        type: "object",
        properties: {
          jobId: { type: "string", description: "Job UUID", minLength: 1 },
        },
        required: ["jobId"],
      },
      options: { codemode: false },
      async execute(input, toolContext) {
        const operations = createToolOperations(getV2Workspace(toolContext))
        return {
          content: await operations.cancel(requiredInputString(input, "jobId")),
        }
      },
    })
  })
}

export default {
  id: "opencode-copilot-plugin",
  setup: setupV2,
  server: CopilotPlugin,
}
