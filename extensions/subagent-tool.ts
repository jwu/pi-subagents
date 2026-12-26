import {
  getMarkdownTheme,
  keyHint,
  SessionManager,
  type AgentToolUpdateCallback,
  type ExtensionAPI,
  type ExtensionContext,
  type ThemeColor,
} from '@earendil-works/pi-coding-agent';
import { Container, Markdown, Spacer, Text } from '@earendil-works/pi-tui';
import {
  delegationDepthLimit,
  inlineAgentSchema,
  type InlineAgentProfile,
  narrowAllowedAgents,
  resolveInlineAgent,
  selectAgentModel,
  selectAgentThinking,
  type ThinkingLevel,
} from '@johnnywu/pi-agent-profiles';
import { existsSync } from 'node:fs';
import * as path from 'node:path';
import type { AgentConfig } from './agent-loader.ts';
import type { SubagentUsageRecord } from './subagent-usage.ts';
import {
  availableSubagentsForAgent,
  type AgentProgress,
  type AgentResult,
  runSubagent,
  subagentSessionDir,
  type SubagentSessionInfo,
  type SubagentSessionMode,
} from './subagent-executor.ts';
import {
  agentLabel,
  contextUsageSeverity,
  formatSubagentDuration,
  formatSubagentResultLines,
  formatUsage,
  type SubagentResultLine,
} from './subagent-render.ts';
import { numberArg, preview, shortenPath, stringArg } from './tool-args.ts';
import {
  allowedAgentNames,
  isPastMaxDepth,
  parseAgentNames,
  parseEnvNumber,
  type RecursionEnv,
} from './env-utils.ts';

const namedAgent = { type: 'string', description: 'Name of the agent to invoke' };
const subagentParams = (allowInline: boolean): any => ({
  type: 'object',
  properties: {
    agent: allowInline ? { anyOf: [namedAgent, inlineAgentSchema] } : namedAgent,
    task: { type: 'string', description: 'Task to delegate to the agent' },
    model: {
      type: 'string',
      description:
        'Optional model ID or provider/model ID. Defaults to the first entry in the agent profile’s models list if configured.',
    },
    thinking: {
      type: 'string',
      enum: ['off', 'minimal', 'low', 'medium', 'high', 'xhigh'],
      description:
        'Optional reasoning level. Defaults to the agent profile’s thinking level and must be in its thinkingLevels list if configured.',
    },
    cwd: { type: 'string', description: 'Working directory for the agent process' },
    session: {
      type: 'string',
      enum: ['none', 'fork'],
      description:
        'Parent session handling: none starts a fresh subagent session, fork branches from the current session',
    },
  },
  required: ['agent', 'task'],
  additionalProperties: false,
});

type SubagentParamsType = {
  agent: string | InlineAgentProfile;
  task: string;
  cwd?: string;
  model?: string;
  thinking?: ThinkingLevel;
  session?: SubagentSessionMode;
};

// pi 1.8 之前没有 appendUsage。
type RegisterablePi = Pick<ExtensionAPI, 'registerTool'> & {
  appendUsage?: (record: SubagentUsageRecord) => void;
};

function usageCallback(pi: RegisterablePi, ctx: ExtensionContext) {
  if (!pi.appendUsage) return;
  let sessionId: string;
  try {
    sessionId = ctx.sessionManager.getSessionId();
    if (!sessionId) return;
  } catch {
    return;
  }
  return (record: SubagentUsageRecord) => {
    try {
      if (ctx.sessionManager.getSessionId() === sessionId) pi.appendUsage?.(record);
    } catch {
      // 会话可能已释放，读取 ctx 或写入用量都会抛错。不能让 stdout 回调中断宿主。
    }
  };
}

export interface RegisterSubagentToolOptions {
  agents: AgentConfig[];
  run?: typeof runSubagent;
  env?: RecursionEnv;
  /** 当前会话代理声明的允许列表，与继承来的列表取交集；空列表表示不能派发。 */
  allowedAgents?: readonly string[];
  /** 当前会话代理（`pi --agent`）的 maxDepth，从本进程所在层算起；会收紧继承来的上限。 */
  maxDepth?: number;
  agentDir?: string;
}

function availableAgentsText(agents: AgentConfig[]): string {
  return (
    agents
      .map((agent) => agent.name)
      .sort()
      .join(', ') || 'none'
  );
}

function toToolResult(result: AgentResult) {
  return {
    content: [{ type: 'text' as const, text: result.output || '(no output)' }],
    details: result,
    isError: result.isError,
  };
}

function toProgressResult(progress: AgentProgress) {
  return {
    content: [{ type: 'text' as const, text: progress.output || '(running...)' }],
    details: progress,
  };
}

const PROGRESS_UPDATE_INTERVAL_MS = 100;

type PendingProgressUpdate = {
  progress: AgentProgress;
  onUpdate: AgentToolUpdateCallback<AgentProgress>;
};

/**
 * 多个独立 subagent 工具调用共享同一批进度更新窗口，避免每个子进程事件都触发 TUI 重绘。
 * 每个工具调用只保留最新快照；终态更新不等待窗口，确保完成状态即时可见。
 */
class ProgressUpdateCoordinator {
  private pending = new Map<string, PendingProgressUpdate>();
  private timer: ReturnType<typeof setTimeout> | undefined;

  queue(
    toolCallId: string,
    progress: AgentProgress,
    onUpdate?: AgentToolUpdateCallback<AgentProgress>,
  ) {
    if (!onUpdate) return;
    this.pending.set(toolCallId, { progress, onUpdate });
    if (!this.timer) this.timer = setTimeout(() => this.flush(), PROGRESS_UPDATE_INTERVAL_MS);
  }

  publishTerminal(
    toolCallId: string,
    progress: AgentProgress,
    onUpdate?: AgentToolUpdateCallback<AgentProgress>,
  ) {
    this.pending.delete(toolCallId);
    this.clearTimerWhenIdle();
    onUpdate?.(toProgressResult(progress));
  }

  forget(toolCallId: string) {
    this.pending.delete(toolCallId);
    this.clearTimerWhenIdle();
  }

  private flush() {
    this.timer = undefined;
    const updates = [...this.pending.values()];
    this.pending.clear();
    for (const { progress, onUpdate } of updates) onUpdate(toProgressResult(progress));
  }

  private clearTimerWhenIdle() {
    if (this.pending.size > 0 || !this.timer) return;
    clearTimeout(this.timer);
    this.timer = undefined;
  }
}

function freshSessionInfo(requested: SubagentSessionMode, warning?: string): SubagentSessionInfo {
  return {
    requested,
    effective: 'none',
    ...(warning ? { warning } : {}),
  };
}

function resolveSubagentSession(
  requested: SubagentSessionMode | undefined,
  childCwd: string,
  ctx: ExtensionContext,
  agentDir?: string,
): SubagentSessionInfo {
  const mode = requested ?? 'none';
  if (mode === 'none') return freshSessionInfo(mode);

  if (path.resolve(childCwd) !== path.resolve(ctx.cwd)) {
    return freshSessionInfo(
      mode,
      `Requested fork session but cwd differs from the parent session; running with a fresh subagent session instead.`,
    );
  }

  const parentSessionFile = ctx.sessionManager?.getSessionFile();
  if (!parentSessionFile) {
    return freshSessionInfo(
      mode,
      'Requested fork session but the parent session is not persisted; running with a fresh subagent session instead.',
    );
  }
  if (!existsSync(parentSessionFile)) {
    return freshSessionInfo(
      mode,
      'Requested fork session but the parent session file was not materialized; running with a fresh subagent session instead.',
    );
  }

  const parentLeafId = ctx.sessionManager?.getLeafId();
  if (!parentLeafId) {
    return freshSessionInfo(
      mode,
      'Requested fork session but the parent session has no current leaf; running with a fresh subagent session instead.',
    );
  }

  try {
    const forkSource = SessionManager.open(
      parentSessionFile,
      subagentSessionDir(childCwd, agentDir),
      childCwd,
    );
    const sessionFile = forkSource.createBranchedSession(parentLeafId);
    if (!sessionFile || !existsSync(sessionFile)) {
      return freshSessionInfo(
        mode,
        'Requested fork session but the forked session file was not materialized; running with a fresh subagent session instead.',
      );
    }

    return { requested: mode, effective: 'fork', file: sessionFile };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return freshSessionInfo(
      mode,
      `Requested fork session but creating the fork failed (${message}); running with a fresh subagent session instead.`,
    );
  }
}

type CollapsedTheme = {
  fg: (name: ThemeColor, text: string) => string;
  bold: (text: string) => string;
};

function styledPathArg(
  args: Record<string, unknown>,
  theme: CollapsedTheme,
  fallback?: string,
): string {
  const path = shortenPath(args.path ?? args.file_path) ?? fallback;
  return path ? theme.fg('accent', path) : theme.fg('toolOutput', '...');
}

function styledLineRange(args: Record<string, unknown>, theme: CollapsedTheme): string {
  if (args.offset === undefined && args.limit === undefined) return '';
  const startLine = numberArg(args, 'offset') ?? 1;
  const limit = numberArg(args, 'limit');
  const endLine = limit !== undefined ? startLine + limit - 1 : undefined;
  return theme.fg('warning', `:${startLine}${endLine !== undefined ? `-${endLine}` : ''}`);
}

function styledLimitSuffix(args: Record<string, unknown>, theme: CollapsedTheme): string {
  const limit = numberArg(args, 'limit');
  return limit !== undefined ? theme.fg('toolOutput', ` (limit ${limit})`) : '';
}

function styledToolTitle(
  name: string,
  args: Record<string, unknown>,
  theme: CollapsedTheme,
): string {
  switch (name) {
    case 'read':
      return `${theme.fg('toolTitle', theme.bold('read'))} ${styledPathArg(args, theme)}${styledLineRange(args, theme)}`;
    case 'bash': {
      const command = stringArg(args, 'command') ?? '';
      const timeout = numberArg(args, 'timeout');
      const timeoutSuffix =
        timeout !== undefined ? theme.fg('muted', ` (timeout ${timeout}s)`) : '';
      return `${theme.fg('toolTitle', theme.bold(`$ ${command || '...'}`))}${timeoutSuffix}`;
    }
    case 'edit':
      return `${theme.fg('toolTitle', theme.bold('edit'))} ${styledPathArg(args, theme)}`;
    case 'write':
      return `${theme.fg('toolTitle', theme.bold('write'))} ${styledPathArg(args, theme)}`;
    case 'find': {
      const pattern = stringArg(args, 'pattern') ?? '';
      return `${theme.fg('toolTitle', theme.bold('find'))} ${theme.fg('accent', pattern)}${theme.fg('toolOutput', ` in ${shortenPath(args.path) ?? '.'}`)}${styledLimitSuffix(args, theme)}`;
    }
    case 'grep': {
      const pattern = stringArg(args, 'pattern') ?? '';
      const glob = stringArg(args, 'glob');
      const limit = numberArg(args, 'limit');
      let text = `${theme.fg('toolTitle', theme.bold('grep'))} ${theme.fg('syntaxKeyword', `/${pattern}/`)}${theme.fg('dim', ' in ')}${theme.fg('accent', shortenPath(args.path) ?? '.')}`;
      if (glob) text += theme.fg('muted', ` (${glob})`);
      if (limit !== undefined) text += theme.fg('toolOutput', ` limit ${limit}`);
      return text;
    }
    case 'ls':
      return `${theme.fg('toolTitle', theme.bold('ls'))} ${styledPathArg(args, theme, '.')}${styledLimitSuffix(args, theme)}`;
    case 'webfetch': {
      const url = stringArg(args, 'url') ?? '';
      const mode = stringArg(args, 'mode');
      return `${theme.fg('toolTitle', theme.bold('webfetch'))} ${theme.fg('accent', url)}${mode ? theme.fg('toolOutput', ` (${mode})`) : ''}`;
    }
    case 'subagent': {
      const agent = agentLabel(args.agent);
      const task = stringArg(args, 'task');
      return `${theme.fg('toolTitle', theme.bold('subagent'))} ${theme.fg('accent', agent)}${task ? ` ${theme.fg('dim', JSON.stringify(preview(task, 60)))}` : ''}`.trimEnd();
    }
    default: {
      const values = Object.values(args).filter((value) => typeof value === 'string') as string[];
      return `${theme.fg('toolTitle', theme.bold(name))}${values.length > 0 ? ` ${theme.fg('dim', JSON.stringify(preview(values[0], 80)))}` : ''}`;
    }
  }
}

function styledCollapsedLine(
  line: SubagentResultLine,
  details: AgentResult | AgentProgress,
  theme: CollapsedTheme,
): string {
  if (line.kind === 'status')
    return theme.fg(details.status === 'error' ? 'error' : 'success', line.text);
  if (line.kind === 'hint') return theme.fg('dim', line.text);
  if (line.kind === 'duration') return theme.fg('muted', line.text);
  if (line.kind === 'tool' && line.tool) {
    const prefix = line.tool.status === 'running' ? theme.fg('warning', '▸') : ' ';
    const pad = ' '.repeat(line.indent ?? 0);
    const suffix = line.suffix ? theme.fg('muted', line.suffix) : '';
    return `${pad}${prefix} ${styledToolTitle(line.tool.name, line.tool.args, theme)}${suffix}`;
  }
  if (line.kind === 'usage') return theme.fg(contextUsageSeverity(details.usage), line.text);
  return line.text;
}

function styledSubagentCall(
  args: SubagentParamsType,
  theme: CollapsedTheme,
  expanded: boolean,
): string {
  const title = `${theme.fg('toolTitle', theme.bold('subagent'))} ${theme.fg('accent', agentLabel(args.agent))}`;
  if (expanded) return `${title}\n${theme.fg('dim', args.task ?? '...')}`;
  return `${title} ${theme.fg('dim', preview(args.task ?? '...', 60))}`;
}

function renderResultLines(
  details: AgentResult | AgentProgress,
  theme: CollapsedTheme,
  options: {
    expanded: boolean;
    suppressOutput?: boolean;
    suppressUsage?: boolean;
    suppressDuration?: boolean;
    expandHint?: string;
    now?: () => number;
  },
): Container {
  const container = new Container();
  for (const line of formatSubagentResultLines(details, options)) {
    if (line.kind === 'blank') {
      container.addChild(new Spacer(1));
      continue;
    }

    const text = styledCollapsedLine(line, details, theme);
    container.addChild(new Text(text, 0, 0));
  }
  return container;
}

function renderCollapsedResult(
  details: AgentResult | AgentProgress,
  theme: CollapsedTheme,
  now?: () => number,
): Container {
  return renderResultLines(details, theme, {
    expanded: false,
    expandHint: keyHint('app.tools.expand', 'to expand'),
    now,
  });
}

/** 子代理运行时只在子进程吐事件时更新，需要自己每秒重绘才能看到耗时走动。 */
const ELAPSED_REFRESH_INTERVAL_MS = 1000;

interface ResultRenderContext {
  invalidate: () => void;
  state: { elapsedInterval?: ReturnType<typeof setInterval> };
}

function syncElapsedRefresh(enabled: boolean, context: ResultRenderContext | undefined): void {
  if (!context) return;
  const state = context.state;
  if (enabled && !state.elapsedInterval) {
    state.elapsedInterval = setInterval(() => context.invalidate(), ELAPSED_REFRESH_INTERVAL_MS);
  } else if (!enabled && state.elapsedInterval) {
    clearInterval(state.elapsedInterval);
    state.elapsedInterval = undefined;
  }
}

export function registerSubagentTool(
  pi: RegisterablePi,
  options: RegisterSubagentToolOptions,
): void {
  const env: RecursionEnv = options.env ?? process.env;
  if (isPastMaxDepth(env)) return;

  const depth = parseEnvNumber(env.PI_SUBAGENT_DEPTH) ?? 0;
  const inheritedMaxDepth = parseEnvNumber(env.PI_SUBAGENT_MAX_DEPTH);
  const depthLimit = delegationDepthLimit(depth, options.maxDepth, inheritedMaxDepth);
  // 工具可能已经注册过且无法撤销，所以到达上限时重新注册为没有可用代理的版本。
  const atDepthLimit = depthLimit !== undefined && depth > depthLimit;

  const inheritedAllowed = allowedAgentNames(env);
  const allowedNames = narrowAllowedAgents(
    options.allowedAgents,
    inheritedAllowed && [...inheritedAllowed],
  );
  const allowed = allowedNames && new Set(allowedNames);
  const allowInline = !atDepthLimit && !allowed;
  const visible = parseAgentNames(env.PI_SUBAGENT_VISIBLE);
  const agents = atDepthLimit
    ? []
    : options.agents.filter(
        ({ name }) => (!allowed || allowed.has(name)) && (!visible || visible.has(name)),
      );
  const runner = options.run ?? runSubagent;
  const progressCoordinator = new ProgressUpdateCoordinator();

  const availableSubagents = agents.map((agent) => agent.name);
  const agentNames = [...availableSubagents].sort().join(', ');
  const sessionGuideline =
    'Use session: "fork" when the delegated task depends on the current conversation, prior discussion, or parent session history. Use the default session: "none" for self-contained tasks.';
  const modelGuidelines = agents.flatMap(({ name, models }) =>
    models?.length ? [`Allowed models for ${name}: ${models.join(', ')}`] : [],
  );
  const thinkingGuidelines = agents.flatMap(({ name, thinking, thinkingLevels }) =>
    thinkingLevels?.length
      ? [`Allowed thinking levels for ${name}: ${thinkingLevels.join(', ')} (default: ${thinking})`]
      : [],
  );
  const promptGuidelines =
    agentNames.length > 0 || allowInline
      ? [
          ...(agentNames ? [`Available subagents: ${agentNames}`] : []),
          ...(allowInline
            ? [
                'For a one-off role, pass an inline agent object with a prompt. Keep the task separate.',
              ]
            : []),
          ...modelGuidelines,
          ...thinkingGuidelines,
          sessionGuideline,
        ]
      : undefined;

  pi.registerTool({
    name: 'subagent',
    label: 'Subagent',
    description: allowInline
      ? 'Delegate a task to a named or inline sub-agent running in an isolated pi process.'
      : 'Delegate a task to a named sub-agent running in an isolated pi process.',
    promptSnippet:
      'Delegate isolated tasks with subagent({ agent, task, cwd?, model?, thinking?, session? }).',
    promptGuidelines,
    parameters: subagentParams(allowInline),

    async execute(
      _toolCallId: string,
      params: SubagentParamsType,
      signal: AbortSignal | undefined,
      onUpdate: AgentToolUpdateCallback<AgentProgress> | undefined,
      ctx: ExtensionContext,
    ) {
      if (atDepthLimit) throw new Error('This agent has reached its delegation depth limit.');
      if (typeof params.agent !== 'string' && !allowInline) {
        throw new Error('Inline agents are not permitted when allowedAgents is restricted.');
      }
      const agent =
        typeof params.agent === 'string'
          ? agents.find((candidate) => candidate.name === params.agent)
          : resolveInlineAgent(params.agent);
      if (!agent) {
        throw new Error(
          `Unknown agent: ${params.agent}. Available agents: ${availableAgentsText(agents)}.`,
        );
      }

      const model = selectAgentModel(agent, params.model, () => ctx.modelRegistry.getAvailable());
      const thinking = selectAgentThinking(agent, params.thinking);
      const childCwd = params.cwd ?? ctx.cwd;
      const session = resolveSubagentSession(params.session, childCwd, ctx, options.agentDir);
      try {
        const result = await runner({
          agent,
          model,
          thinking,
          task: params.task,
          cwd: childCwd,
          signal,
          depth: depth + 1,
          inheritedMaxDepth: depthLimit,
          availableAgents: availableSubagentsForAgent(agent, availableSubagents),
          allowInline: allowInline && !agent.allowedAgents,
          agentDir: options.agentDir,
          session,
          toolCallId: _toolCallId,
          onUsage: usageCallback(pi, ctx),
          onProgress: (progress) => {
            if (progress.status === 'running') {
              progressCoordinator.queue(_toolCallId, progress, onUpdate);
            } else {
              progressCoordinator.publishTerminal(_toolCallId, progress, onUpdate);
            }
          },
        });

        return toToolResult(result);
      } finally {
        // Pi 会忽略工具 promise 结算后的 onUpdate；丢弃滞留快照以避免无效的延迟回调。
        progressCoordinator.forget(_toolCallId);
      }
    },

    renderCall(args, theme, context) {
      const typedArgs = args as SubagentParamsType;
      return new Text(styledSubagentCall(typedArgs, theme, context.expanded), 0, 0);
    },

    renderResult(result, options, theme, context?: ResultRenderContext) {
      const details = result.details as AgentResult | AgentProgress | undefined;
      if (!details) {
        const first = result.content[0];
        return new Text(first?.type === 'text' ? first.text : '(no output)', 0, 0);
      }

      syncElapsedRefresh(details.status === 'running', context);
      const now = Date.now;

      if (options.expanded) {
        const container = renderResultLines(details, theme, {
          expanded: true,
          suppressOutput: true,
          suppressUsage: true,
          suppressDuration: true,
          now,
        });
        container.addChild(new Spacer(1));
        container.addChild(new Markdown(details.output || '(no output)', 0, 0, getMarkdownTheme()));
        container.addChild(new Spacer(1));
        container.addChild(
          new Text(theme.fg(contextUsageSeverity(details.usage), formatUsage(details)), 0, 0),
        );
        // 耗时固定收在最下面一行，与收起态保持一致。
        container.addChild(
          new Text(theme.fg('muted', formatSubagentDuration(details, { now })), 0, 0),
        );
        return container;
      }

      return renderCollapsedResult(details, theme, now);
    },
  });
}
