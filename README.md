# pi-subagents

Sub-agents extension for [pi](https://github.com/badlogic/pi-mono) coding agent.

Delegates tasks to isolated pi child processes — each running with its own model, system prompt, and tool set. Sub-agents start with a fresh session by default; pass `session: "fork"` to branch from the current parent pi session.

## Install

```bash
pi install npm:@johnnywu/pi-subagents
```

## Quick start

### 1. Define an agent

Create a `.pi/agents/code-reviewer.md` file in your project:

```markdown
---
name: code-reviewer
description: Reviews code changes for correctness and style
tools: read, grep, find, ls, bash
models: anthropic/claude-sonnet-4-6, magpie/claude/*, deep-*
thinking: low
---

You are a code reviewer. When given a diff or file list, read the relevant
files and provide a concise review covering:

- Logic errors and edge cases
- Style and consistency issues
- Performance concerns
- Test coverage gaps
```

### 2. Use it

The `subagent` tool is automatically registered. In a pi session:

```
Review the changes in src/auth.ts using the code-reviewer agent
```

Or instruct pi to delegate:

```
Run the code-reviewer agent on the last three commits
```

By default, sub-agents do not inherit parent conversation history. For tasks that need the current conversation, request a forked session:

```ts
subagent({
  agent: 'code-reviewer',
  task: 'Review the approach we just discussed',
  session: 'fork',
});
```

`session` is optional and accepts:

| Value  | Behavior                                                                                             |
| ------ | ---------------------------------------------------------------------------------------------------- |
| `none` | Default. Start a new sub-agent session in the subagents session directory.                           |
| `fork` | Fork the current parent session at its active leaf and run the sub-agent with that branched session. |

If `fork` is requested but unavailable, pi-subagents falls back to `none` and shows a warning in the tool details/rendering. Fallback happens when the parent session is not persisted, has no current leaf, the forked session file is not materialized, or the call uses a `cwd` different from the parent session cwd.

The tool prompt also guides the model to choose `session: "fork"` when a delegated task depends on the current conversation, prior discussion, or parent session history, and to keep `session: "none"` for self-contained tasks.

### Inline agents

For a single task, pass an object as `agent`. This works even with no agent files installed.

```ts
subagent({
  agent: {
    name: 'test-reviewer',
    prompt: 'Check whether the tests cover failure cases. Cite file names and line numbers.',
    tools: ['read', 'grep', 'find'],
    systemPromptMode: 'append',
    maxDepth: 0,
  },
  task: 'Review the tests in src/auth.',
  session: 'fork',
});
```

Only `agent.prompt` is required inside the object. It supplies the role instructions. The separate `task` describes the work. The optional `name` is a display label that defaults to `inline`. An inline agent never loads or updates a preset with the same name.

Use `systemPromptMode` for `append` (default), `replace`, or `replace-all`. Pass `models`, `tools`, `skills`, `thinkingLevels`, and `allowedAgents` as arrays of strings. The remaining optional fields are `description`, `thinking`, `maxDepth`, and `debug`. The same model, reasoning, session, and depth rules apply to both forms.

When the caller has an explicit or inherited delegation allowlist, it can invoke only permitted presets by name. An inline agent with a matching name is still blocked. An inline agent can restrict its own children with `allowedAgents` or disable further delegation with `maxDepth: 0`.

### Available subagents in the prompt

The extension exposes discovered sub-agents to the model when the active tool set includes `subagent`:

- The `subagent` tool keeps a one-line prompt guideline:
  `Available subagents: code-reviewer, refactor, test-writer`
- At agent-start time, the system prompt gets an independent block:

```text
Available subagents:
- code-reviewer
- refactor
- test-writer
```

The launcher passes the selected profile to the child Pi. The child applies it through `@johnnywu/pi-agent-profiles` before its first request. Pi renders the selected skills and project context for that session.

### What goes into the sub-agent system prompt

| Component                                         | `append`                                    | `replace`                                     | `replace-all`                                 |
| ------------------------------------------------- | ------------------------------------------- | --------------------------------------------- | --------------------------------------------- |
| pi default system prompt                          | ✅ kept                                     | ❌ replaced                                   | ❌ replaced                                   |
| Project context files (AGENTS.md/CLAUDE.md, etc.) | ✅ included                                 | ✅ included                                   | ❌ skipped                                    |
| Agent body (.md file body)                        | ✅ appended                                 | ✅ becomes the prompt                         | ✅ becomes the prompt                         |
| Skills XML block                                  | ✅ appended                                 | ✅ appended                                   | ✅ appended                                   |
| Available tools / Guidelines block                | from default prompt                         | automatically injected after agent body        | automatically injected after agent body        |
| Available subagents                               | supplied by active `subagent` tool metadata | supplied by active `subagent` tool metadata   | supplied by active `subagent` tool metadata   |

`append` keeps Pi's default prompt and tool guidelines, then adds the agent body after the existing addendum. Pi renders the selected skills in its skills section.
`replace` swaps out pi's default prompt for the agent body while keeping pi context files.
`replace-all` is the fully isolated mode: it swaps out pi's default prompt and skips pi context files.

For `replace` and `replace-all`, the shared library adds the runtime `Available tools` and `Guidelines` blocks after the agent body, or at the optional `<pi-subagents-runtime-tools />` marker.

Breaking change: the old `replace` behavior is now `replace-all`. Existing agents that need to keep skipping AGENTS.md/CLAUDE.md should change `systemPrompt: replace` to `systemPrompt: replace-all`.

Available subagents are supplied through the active `subagent` tool's `promptGuidelines`, after `PI_SUBAGENT_ALLOWED` and recursion depth filtering are applied.

### Debug a sub-agent prompt

Set `debug: true` in an agent's frontmatter to export that sub-agent's effective runtime system prompt on each run:

```markdown
---
name: scout
debug: true
---
```

The child process writes `debug-system-prompt.md` in the project cwd. The file contains the prompt visible during `before_agent_start`, including `systemPrompt` append/replace/replace-all behavior, tools/guidelines, skills, project context files in append and replace modes, and active tool prompt metadata.

## Agent configuration

Agents are Markdown files with scalar frontmatter.

| Field           | Required | Default        | Description                                                                                                                                                                                                                                                                                                             |
| --------------- | -------- | -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `name`          | **yes**  | —              | Unique agent identifier                                                                                                                                                                                                                                                                                                 |
| `description`   | no       | —              | Human-readable summary                                                                                                                                                                                                                                                                                                  |
| `tools`         | no       | _none_         | Comma-separated tool whitelist (`read, write, bash, grep`, etc.)                                                                                                                                                                                                                                                        |
| `models`        | no       | Pi default     | Comma-separated model IDs or `*` patterns. |
| `thinking`      | no       | first `thinkingLevels` entry, else `off` | Default reasoning level: `off`, `minimal`, `low`, `medium`, `high`, `xhigh` |
| `thinkingLevels` | no      | _any_          | Comma-separated reasoning levels a caller may request. `thinking`, when set, must be in the list. |
| `systemPrompt`  | no       | `append`       | How the body is applied: `append` (append to pi default system prompt and project context), `replace` (replace pi default prompt while keeping project context), or `replace-all` (replace pi default prompt and skip project context). In `replace` modes, the runtime tools/guidelines block is injected automatically. |
| `skills`        | no       | _none_         | Comma-separated skill names or simple wildcard patterns (`*`, `obsidian-*`) to load (resolved from project `.agents/skills/`, `.pi/skills/`, global `~/.pi/agent/skills/`, or npm packages)                                                                                                                             |
| `allowedAgents` | no       | _all_          | Comma-separated list of sub-agents this agent may spawn                                                                                                                                                                                                                                                                 |
| `maxDepth`      | no       | `10`           | Maximum recursion depth (`0` = no sub-agents, `1` = one level, etc.)                                                                                                                                                                                                                                                    |
| `debug`         | no       | `false`        | When `true`, export the effective runtime system prompt to `debug-system-prompt.md`                                                                                                                                                                                                                                     |

The Markdown body after the frontmatter is the agent's system prompt.

Pass a specific model with `subagent({ agent: 'code-reviewer', task: 'Review the changes', model: 'magpie/claude/sonnet' })`. The tool rejects models outside the profile's list before starting the child. Omitting `model` selects the first configured entry. If that entry contains `*`, the tool picks the first available Pi model that matches or reports a missing match. An omitted or empty `models` list allows any selection. Rename an existing `model:` field to `models:`. Profiles with the old field produce a warning and are skipped.

Pass a reasoning level with `subagent({ agent: 'code-reviewer', task: 'Review the changes', thinking: 'high' })`. It replaces the profile default. The tool rejects levels outside a configured `thinkingLevels` list before starting the child. Omitting `thinking` uses `thinking`, else the first `thinkingLevels` entry, else `off`.

A field name outside this table is an error: the profile is skipped with a warning, so a misspelled `maxDepth` or `allowedAgents` cannot silently lift a limit.

`skills` entries match the skill frontmatter `name`. Use `skills: *` to load all available skills, or prefix-style patterns such as `skills: obsidian-*` to load matching skills. Only `*` is supported as a wildcard; glob features like `?` or `{a,b}` are not supported.

### Example with all fields

```markdown
---
name: orchestrator
description: High-level planner that delegates to specialists
tools: subagent, read, grep, find
models: anthropic/claude-sonnet-4-6, magpie/claude/*, deep-*
thinking: high
systemPrompt: append
skills: tdd, obsidian-*
allowedAgents: code-reviewer, refactor, test-writer
maxDepth: 2
debug: false
---

You are an orchestrator. Break complex tasks into sub-tasks and delegate
them to specialist agents. Combine their results and report a summary.
```

## Agent discovery

Agents are discovered from two locations (project overrides global):

| Scope   | Path                      |
| ------- | ------------------------- |
| Global  | `~/.pi/agent/agents/*.md` |
| Project | `.pi/agents/*.md`         |

Only `.md` files are scanned. Files are parsed at extension load time; parse errors produce warnings but don't block other agents.

## Recursion control

Sub-agents can spawn their own sub-agents (if the `subagent` tool is in their whitelist). Two mechanisms prevent unbounded recursion:

**`maxDepth`** — How many levels of sub-agents may run below this agent, counted from the agent's own level wherever it runs. `maxDepth: 0` means the agent cannot spawn sub-agents. `maxDepth: 1` allows one level, etc. Defaults to `10`.

The limit passes down the chain, and a descendant can tighten it but not widen it. If `a`, `b`, and `c` each declare `maxDepth: 3`, and `a` spawns `b`, `b` spawns `c`, and `c` spawns `d`, then `d` cannot spawn: it is already three levels below `a`, whatever `c` or `d` declare.

**`allowedAgents`** — Whitelist enforced by the parent before spawning. A child process never sees agent names outside its parent's whitelist. When the profile's list and the parent's own list have no name in common, the child cannot delegate to any agent.

The available-subagents prompt entries respect the same filtering: parent sessions use the currently visible agents, and child sessions only list agents allowed by their parent.

A session that itself runs as an agent, such as `pi --agent` from pi-config, announces its own limits by emitting `pi-subagents:configure` with `{ allowedAgents?, maxDepth? }` on `pi.events`. The `subagent` tool then offers only those agents and counts `maxDepth` from that session's level.

These are passed via environment variables (`PI_SUBAGENT_DEPTH`, `PI_SUBAGENT_MAX_DEPTH`, `PI_SUBAGENT_ALLOWED`). Unrestricted callers pass visible preset names through `PI_SUBAGENT_VISIBLE` so nested inline calls remain available even when there are no presets. Child processes also receive `PI_SUBAGENT_NAME`, `PI_SUBAGENT_SYSTEM_PROMPT_MODE`, and `PI_SUBAGENT_SESSION` so runtime hooks can distinguish prompt mode and effective session mode.

## Session storage

Sub-agent sessions are saved as `.jsonl` files for post-hoc debugging:

```
~/.pi/agent/sessions/--{safe-project-path}--/subagents/
  ├── 2026-05-31T03-47-16-502Z_019e7c24-a395-707a-a262-ec5b1664ffa7.jsonl
  └── ...
```

When `pi.appendUsage()` is available, parent session totals include completed assistant requests from subagents, including nested delegations and requests completed before a failure. `/session` attributes each request to its reported provider and model. Each `subagent` usage entry identifies the agent and child session in its `note`, falling back to the tool call ID when the session header is unavailable. Reports that scan both parent and child files should exclude these mirrored entries from global totals. Without this API, the tool result still shows usage.

Each file contains one JSON object per line — session headers, messages, tool calls, and usage data. Parent pi sessions live in the same project directory (no `subagents/` subdirectory). When `session: "fork"` succeeds, the branched child session is still written under `subagents/` and points back to the parent session in its header.

## Development

```bash
bun install

# Run tests
bun test

# Type-check
bun run typecheck

# Format
bun run format

# Release (requires GH_TOKEN and NPM_TOKEN)
gh workflow run release.yml --ref main -f mode=preview
# After a successful preview, publish the same main commit via npm OIDC.
gh workflow run release.yml --ref main -f mode=publish
```

This project uses [semantic-release](https://semantic-release.gitbook.io) with [conventional commits](https://www.conventionalcommits.org/).

## License

MIT
