# OpenCode V2 plugin API migration

Reference for the next update of this plugin. Describes why the plugin fails to
load and the exact change required.

## Symptom

OpenCode reports the project server plugin as failed:

```
Plugin:   .opencode/plugins/copilot.ts
Status:   failed
Runtime:  server
Error:    Plugin must export a default definition with an id and an effect or setup function.
Reference: err_fbc6afdf
```

## Root cause

Plugin-API version mismatch. The plugin default-exports a **V1 async function**,
but the running CLI loads plugins with the **V2** loader, which requires the
module's `default` export to be an **object** with `id` plus `effect` or `setup`.

A function is not an object, so the loader's schema decode fails. This is a
shape error, not a missing dependency, environment variable, or credential.

## Log evidence

Source: `~/.local/share/opencode/log/opencode.log`, line 71676 (server run
`77456b24`, CLI version `2.4.3`).

```
level=WARN message="failed to load plugin"
  target="...\.opencode\plugins\copilot.ts" ref=err_fbc6afdf
  cause="Cause([Fail(PluginModule.LoadError: Plugin must export a default definition
    with an id and an effect or setup function.
    (cause: SchemaError(Expected object at [\"default\"])))])"  role=server
```

Corroboration from the same run:

| Plugin | Default export | Result |
| --- | --- | --- |
| `copilot.ts` (this project) | async function | failed: `Expected object at ["default"]` |
| `alethe-bridge.js` (global) | none | failed: `Missing key at ["default"]` |
| `context-mode` | `{ id, server, setup }` | loaded |
| `@dietrichgebert/ponytail` | `{ id, setup, server }` | loaded |

## Where the plugin is wired

- Entry: `.opencode/plugins/copilot.ts` → `export { default } from "../../plugins/copilot/dist/plugin.js"`.
- Source: `plugins/copilot/src/plugin.ts:21` defines `CopilotPlugin` as a function; `plugins/copilot/src/plugin.ts:100` default-exports it.
- Built artifact: `plugins/copilot/dist/plugin.js` (rebuilt by `npm run build`). The entry pulls `dist`, so the fix must be in `plugins/copilot/src/` and rebuilt.

## Version facts

- CLI server: `@opencode/cli` **2.4.3**
  (`%APPDATA%\npm\node_modules\@opencode\cli\node_modules\@opencode\cli-windows-x64\bin\opencode.exe`;
  repo `github.com/anomalyco/opencode`).
- Plugin types: `@opencode-ai/plugin` **1.19.6** (installed; also `latest` on npm).
  Its root API types the **V1** shape only: `Plugin = (input, options) => Promise<Hooks>`.
  `tsc` therefore accepts the current code while the CLI rejects it at runtime.
- The V2 API is a subpath (`@opencode-ai/plugin/v2/promise`, `/v2/effect`):
  `interface Plugin { readonly id: string; readonly setup: (ctx) => Promise<void> | void }`.
- Gap: 1.19.6's published V2 `PluginContext` types do **not** include the
  `tool`/`session`/`event` domains the 2.4.3 CLI actually provides (confirmed by
  the CLI binary and by working peer plugins). Any V2 port needs a cast or a
  plain-JS entry.

## Recommended fix

Export the dual-shape object, exactly as the plugins that load successfully do.
`ponytail.mjs` states it directly: "V2 reads `id` + `setup`, V1 calls `server()`".
`context-mode/opencode/plugin.js:34907` does `{ id: PLUGIN_ID, server, setup }`.

In `plugins/copilot/src/plugin.ts`:

```ts
export default {
  id: "opencode-copilot-plugin",
  // V2: register tools via the tool domain.
  setup: async (ctx) => { /* see below */ },
  // V1 fallback, unchanged.
  server: CopilotPlugin,
}
```

### V2 tool registration

Verified shape from `context-mode/opencode/plugin.js:34856`:

```js
await ctx.tool.transform((editor) => {
  editor.add({
    name,
    description,
    input: /* JSON Schema */,
    options: { codemode: false },
    async execute(input, context) {
      return { content: /* ... */ }
    },
  })
})
```

The existing tools use the `tool()` helper with zod args; V2 needs JSON Schema
(`editor.add` takes `input` as JSON Schema). Convert args accordingly.

## Verification

1. Change `plugins/copilot/src/plugin.ts` to the object default export; rebuild with `npm run build`.
2. Restart OpenCode and confirm the plugin loads (no `failed to load plugin` for
   `copilot.ts` in `~/.local/share/opencode/log/opencode.log`).
3. Call one tool (e.g. `copilot_status`) to confirm registration.

## Out of scope / notes

- `alethe-bridge.js` fails for a different reason (no default export) and is a
  global plugin, not part of this repo.
- No credential or `COPILOT_CLI_PATH` setting is involved in this failure; the
  module loads and is rejected on shape.
