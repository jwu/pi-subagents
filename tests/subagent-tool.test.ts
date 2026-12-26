import { describe, expect, test } from 'bun:test';
import { initTheme, SessionManager } from '@earendil-works/pi-coding-agent';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { registerSubagentTool } from '../extensions/subagent-tool.ts';
import type { AgentConfig } from '../extensions/agent-loader.ts';
import type { AgentProgress, AgentResult } from '../extensions/subagent-executor.ts';

const agent: AgentConfig = {
  name: 'scout',
  tools: ['read'],
  thinking: 'off',
  systemPromptMode: 'replace',
  maxDepth: 10,
  debug: false,
  prompt: 'Scout.',
  source: 'global',
  filePath: '/agents/scout.md',
};

initTheme();

const testTheme = {
  fg: (_name: string, text: string) => text,
  bold: (text: string) => text,
};

const markerTheme = {
  fg: (name: string, text: string) => `<${name}>${text}</${name}>`,
  bold: (text: string) => `<bold>${text}</bold>`,
};

describe('registerSubagentTool', () => {
  test('runs an inline agent without presets and validates its overrides before launch', async () => {
    const registered: any[] = [];
    const calls: unknown[] = [];
    registerSubagentTool(
      { registerTool: (tool: unknown) => registered.push(tool) },
      {
        agents: [],
        env: { PI_SUBAGENT_DEPTH: '1', PI_SUBAGENT_MAX_DEPTH: '2' },
        run: async (options) => {
          calls.push(options);
          return { output: 'done' } as AgentResult;
        },
      },
    );
    const tool = registered[0];
    expect(tool.parameters.properties.agent.anyOf[1].required).toEqual(['prompt']);
    const inline = {
      prompt: 'Review tests.',
      systemPromptMode: 'replace-all',
      tools: ['read'],
      models: ['provider/a'],
      thinkingLevels: ['low', 'high'],
      maxDepth: 0,
    };
    const invoke = (overrides = {}) =>
      tool.execute('call', { agent: inline, task: 'Review', ...overrides }, undefined, undefined, {
        cwd: '/repo',
      });
    await expect(invoke({ agent: { prompt: ' ' } })).rejects.toThrow('prompt');
    await expect(invoke({ model: 'provider/b' })).rejects.toThrow('not allowed');
    await expect(invoke({ thinking: 'medium' })).rejects.toThrow('not allowed');
    await invoke({ thinking: 'high' });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      agent: { ...inline, name: 'inline', source: 'inline', filePath: '' },
      task: 'Review',
      model: 'provider/a',
      thinking: 'high',
      depth: 2,
      inheritedMaxDepth: 2,
      availableAgents: [],
      allowInline: true,
    });
  });

  test('blocks inline agents even when their name matches a permitted preset', async () => {
    for (const scope of [
      { allowedAgents: ['scout'] },
      { allowedAgents: [] },
      { env: { PI_SUBAGENT_ALLOWED: 'scout' } },
      { env: { PI_SUBAGENT_ALLOWED: '' } },
      { maxDepth: 0 },
    ]) {
      const registered: any[] = [];
      registerSubagentTool(
        { registerTool: (tool: unknown) => registered.push(tool) },
        {
          agents: [agent],
          env: {},
          ...scope,
          run: async () => {
            throw new Error('unexpected launch');
          },
        },
      );
      const tool = registered[0];
      expect(tool.parameters.properties.agent.type).toBe('string');
      await expect(
        tool.execute(
          'call',
          { agent: { name: 'scout', prompt: 'Override' }, task: 'Review' },
          undefined,
          undefined,
          { cwd: '/repo' },
        ),
      ).rejects.toThrow('maxDepth' in scope ? 'depth limit' : 'allowedAgents');
    }
  });

  test('keeps nested inline delegation available with no visible presets', async () => {
    const registered: any[] = [];
    registerSubagentTool(
      { registerTool: (tool: unknown) => registered.push(tool) },
      {
        agents: [agent],
        env: { PI_SUBAGENT_VISIBLE: '' },
        run: async (options) => {
          expect(options.agent.source).toBe('inline');
          expect(options.availableAgents).toEqual([]);
          expect(options.allowInline).toBe(false);
          return { output: 'done' } as AgentResult;
        },
      },
    );
    const invoke = (agent: unknown) =>
      registered[0].execute('call', { agent, task: 'Review' }, undefined, undefined, {
        cwd: '/repo',
      });
    await expect(invoke('scout')).rejects.toThrow('Unknown agent');
    await invoke({ name: 'scout', prompt: 'Review', allowedAgents: ['scout'] });
  });

  test('filters registered agents through PI_SUBAGENT_ALLOWED', async () => {
    const registered: any[] = [];
    const writer: AgentConfig = { ...agent, name: 'writer' };

    registerSubagentTool(
      { registerTool: (tool: unknown) => registered.push(tool) },
      {
        agents: [agent, writer],
        env: { PI_SUBAGENT_ALLOWED: 'scout' },
        run: async () => {
          throw new Error('writer should not run');
        },
      },
    );

    await expect(
      registered[0].execute(
        'call-1',
        { agent: 'writer', task: 'Edit code' },
        undefined,
        undefined,
        { cwd: '/repo' },
      ),
    ).rejects.toThrow('Unknown agent: writer. Available agents: scout.');
  });

  test('validates a caller model and forwards the resolved default or selection to the runner', async () => {
    const registered: any[] = [];
    const models: Array<string | undefined> = [];
    registerSubagentTool(
      { registerTool: (tool: unknown) => registered.push(tool) },
      {
        agents: [{ ...agent, models: ['magpie/claude/*', 'deep-*'] }],
        run: async ({ model }) => {
          models.push(model);
          return { output: 'done' } as AgentResult;
        },
      },
    );

    const ctx = {
      cwd: '/repo',
      modelRegistry: { getAvailable: () => [{ provider: 'magpie', id: 'claude/sonnet' }] },
    };
    const invoke = (model?: string) =>
      registered[0].execute(
        'call-1',
        { agent: 'scout', task: 'Scout', model },
        undefined,
        undefined,
        ctx,
      );
    await invoke();
    await invoke('deepseek/deep-flash');
    await expect(invoke('other/model')).rejects.toThrow('Model "other/model" is not allowed');
    expect(models).toEqual(['magpie/claude/sonnet', 'deepseek/deep-flash']);
  });

  test('validates a caller thinking level and forwards the default or selection to the runner', async () => {
    const registered: any[] = [];
    const levels: Array<string | undefined> = [];
    registerSubagentTool(
      { registerTool: (tool: unknown) => registered.push(tool) },
      {
        agents: [{ ...agent, thinking: 'medium', thinkingLevels: ['low', 'medium', 'high'] }],
        run: async ({ thinking }) => {
          levels.push(thinking);
          return { output: 'done' } as AgentResult;
        },
      },
    );
    expect(registered[0].promptGuidelines).toContain(
      'Allowed thinking levels for scout: low, medium, high (default: medium)',
    );

    const ctx = { cwd: '/repo', modelRegistry: { getAvailable: () => [] } };
    const invoke = (thinking?: string) =>
      registered[0].execute(
        'call-1',
        { agent: 'scout', task: 'Scout', thinking },
        undefined,
        undefined,
        ctx,
      );
    await invoke();
    await invoke('high');
    await expect(invoke('xhigh')).rejects.toThrow(
      'Thinking level "xhigh" is not allowed for agent "scout"',
    );
    expect(levels).toEqual(['medium', 'high']);
  });

  test('narrows the session agent allowlist to the inherited one', () => {
    const offered = (allowedAgents: string[] | undefined, env: Record<string, string>) => {
      const registered: any[] = [];
      registerSubagentTool(
        { registerTool: (tool: unknown) => registered.push(tool) },
        { agents: [agent, { ...agent, name: 'writer' }], env, allowedAgents },
      );
      return registered[0].promptGuidelines?.[0];
    };

    expect(offered(['scout', 'writer'], {})).toBe('Available subagents: scout, writer');
    // 会话代理声明的列表不能越过父进程通过环境变量留下的限制。
    expect(offered(['scout', 'writer'], { PI_SUBAGENT_ALLOWED: 'scout' })).toBe(
      'Available subagents: scout',
    );
    expect(offered(undefined, { PI_SUBAGENT_ALLOWED: 'writer' })).toBe(
      'Available subagents: writer',
    );
    expect(offered([], {})).toBeUndefined();
    // 父进程写出的空列表表示一个代理都不允许。
    expect(offered(undefined, { PI_SUBAGENT_ALLOWED: '' })).toBeUndefined();
    expect(offered(['scout'], { PI_SUBAGENT_ALLOWED: '' })).toBeUndefined();
  });

  test('limits delegation by the maxDepth of the session agent', async () => {
    const scopeFor = (options: { maxDepth: number; env?: Record<string, string> }) => {
      const registered: any[] = [];
      let passed: { depth?: number; inheritedMaxDepth?: number } | undefined;
      registerSubagentTool(
        { registerTool: (tool: unknown) => registered.push(tool) },
        {
          agents: [agent],
          env: options.env ?? {},
          maxDepth: options.maxDepth,
          run: async ({ depth, inheritedMaxDepth }) => {
            passed = { depth, inheritedMaxDepth };
            return { output: 'done' } as AgentResult;
          },
        },
      );
      const call = registered[0].execute(
        'call-1',
        { agent: 'scout', task: 'Scout' },
        undefined,
        undefined,
        { cwd: '/repo' },
      );
      return { tool: registered[0], call, passed: () => passed };
    };

    // maxDepth: 0 的顶层代理不能派发，工具也不再列出可用代理。
    const none = scopeFor({ maxDepth: 0 });
    await expect(none.call).rejects.toThrow('delegation depth limit');
    expect(none.tool.promptGuidelines).toBeUndefined();
    expect(none.passed()).toBeUndefined();

    // maxDepth: 1 允许一层：子进程在第 1 层，继承到的上限是第 0 层，所以不能再往下派发。
    const one = scopeFor({ maxDepth: 1 });
    await one.call;
    expect(one.passed()).toEqual({ depth: 1, inheritedMaxDepth: 0 });

    // 会话代理只能收紧继承来的上限，不能放宽。
    const nested = scopeFor({
      maxDepth: 5,
      env: { PI_SUBAGENT_DEPTH: '1', PI_SUBAGENT_MAX_DEPTH: '1' },
    });
    await nested.call;
    expect(nested.passed()).toEqual({ depth: 2, inheritedMaxDepth: 1 });
  });

  test('does not register subagent when current process is past max depth', () => {
    const registered: any[] = [];

    registerSubagentTool(
      { registerTool: (tool: unknown) => registered.push(tool) },
      {
        agents: [agent],
        env: { PI_SUBAGENT_DEPTH: '2', PI_SUBAGENT_MAX_DEPTH: '1' },
      },
    );

    expect(registered).toEqual([]);
  });

  test('forwards an in-flight tool abort signal to the runner', async () => {
    const registered: any[] = [];
    const controller = new AbortController();
    let signalSeenByRunner: AbortSignal | undefined;
    let resolveStarted: (() => void) | undefined;
    const started = new Promise<void>((resolve) => {
      resolveStarted = resolve;
    });

    registerSubagentTool(
      { registerTool: (tool: unknown) => registered.push(tool) },
      {
        agents: [agent],
        run: async (options) => {
          signalSeenByRunner = options.signal;
          resolveStarted?.();

          await new Promise<void>((resolve) => {
            options.signal?.addEventListener('abort', () => resolve(), { once: true });
          });

          return {
            agent: 'scout',
            status: 'error',
            output: '',
            tools: [],
            usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, contextTokens: 0 },
            startedAt: 1,
            elapsedMs: 2,
            isError: true,
            exitCode: 143,
            stderr: '',
          };
        },
      },
    );

    const execution = registered[0].execute(
      'call-1',
      { agent: 'scout', task: 'Wait for cancellation' },
      controller.signal,
      undefined,
      { cwd: '/repo' },
    );

    await started;
    expect(signalSeenByRunner).toBe(controller.signal);
    expect(signalSeenByRunner?.aborted).toBe(false);

    controller.abort();
    await execution;
    expect(signalSeenByRunner?.aborted).toBe(true);
  });

  test('passes a forked parent session to the subagent when session is fork', async () => {
    const registered: any[] = [];
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pi-subagents-tool-'));

    try {
      const parentSessionDir = path.join(tempDir, 'parent-sessions');
      const parent = SessionManager.create('/repo', parentSessionDir);
      parent.appendMessage({
        role: 'user',
        content: [{ type: 'text', text: 'Parent context' }],
      } as any);
      parent.appendMessage({
        role: 'assistant',
        content: [{ type: 'text', text: 'Parent answer' }],
      } as any);

      registerSubagentTool(
        { registerTool: (tool: unknown) => registered.push(tool) },
        {
          agents: [agent],
          agentDir: tempDir,
          run: async (options) => {
            expect(options.session).toMatchObject({ requested: 'fork', effective: 'fork' });
            expect(options.session?.file).toContain('/subagents/');
            expect(options.session?.file).toBeTruthy();
            await expect(fs.stat(options.session!.file!)).resolves.toBeTruthy();
            return {
              agent: 'scout',
              status: 'done',
              output: 'ok',
              tools: [],
              usage: {
                input: 0,
                output: 0,
                cacheRead: 0,
                cacheWrite: 0,
                cost: 0,
                contextTokens: 0,
              },
              startedAt: 1,
              elapsedMs: 2,
              session: options.session,
              isError: false,
              exitCode: 0,
              stderr: '',
            };
          },
        },
      );

      for (const target of ['scout', { name: 'scout', prompt: 'Scout.' }]) {
        const result = await registered[0].execute(
          'call-1',
          { agent: target, task: 'Use parent context', session: 'fork' },
          undefined,
          undefined,
          { cwd: '/repo', sessionManager: parent },
        );

        expect(result.details.session).toMatchObject({ requested: 'fork', effective: 'fork' });
      }
    } finally {
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  });

  test('falls back to a fresh session when the forked session file is not materialized', async () => {
    const registered: any[] = [];
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'pi-subagents-tool-'));

    try {
      // 0.99.0 起 SessionManager.create 会在第一条 user 消息时立刻写文件，
      // 无法再用它模拟“有路径但文件未落盘”的父会话；这里用最小 mock。
      const parent = {
        getSessionFile: () => path.join(tempDir, 'parent-sessions', 'missing.jsonl'),
        getLeafId: () => 'leaf',
      } as any;

      registerSubagentTool(
        { registerTool: (tool: unknown) => registered.push(tool) },
        {
          agents: [agent],
          agentDir: tempDir,
          run: async (options) => {
            expect(options.session).toMatchObject({ requested: 'fork', effective: 'none' });
            expect(options.session?.warning).toContain('not materialized');
            return {
              agent: 'scout',
              status: 'done',
              output: 'ok',
              tools: [],
              usage: {
                input: 0,
                output: 0,
                cacheRead: 0,
                cacheWrite: 0,
                cost: 0,
                contextTokens: 0,
              },
              startedAt: 1,
              elapsedMs: 2,
              session: options.session,
              isError: false,
              exitCode: 0,
              stderr: '',
            };
          },
        },
      );

      await registered[0].execute(
        'call-1',
        { agent: 'scout', task: 'Use parent context', session: 'fork' },
        undefined,
        undefined,
        { cwd: '/repo', sessionManager: parent },
      );
    } finally {
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  });

  test('falls back to a fresh session with a warning when fork cwd differs from parent cwd', async () => {
    const registered: any[] = [];

    registerSubagentTool(
      { registerTool: (tool: unknown) => registered.push(tool) },
      {
        agents: [agent],
        run: async (options) => {
          expect(options.session).toMatchObject({ requested: 'fork', effective: 'none' });
          expect(options.session?.warning).toContain('cwd differs');
          return {
            agent: 'scout',
            status: 'done',
            output: 'ok',
            tools: [],
            usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, contextTokens: 0 },
            startedAt: 1,
            elapsedMs: 2,
            session: options.session,
            isError: false,
            exitCode: 0,
            stderr: '',
          };
        },
      },
    );

    const result = await registered[0].execute(
      'call-1',
      { agent: 'scout', task: 'List files', cwd: '/other', session: 'fork' },
      undefined,
      undefined,
      { cwd: '/repo' },
    );

    expect(result.details.session).toMatchObject({ requested: 'fork', effective: 'none' });
  });

  test('passes incremented depth while current process is within max depth', async () => {
    const registered: any[] = [];

    registerSubagentTool(
      { registerTool: (tool: unknown) => registered.push(tool) },
      {
        agents: [agent],
        env: { PI_SUBAGENT_DEPTH: '2', PI_SUBAGENT_MAX_DEPTH: '3' },
        run: async (options) => {
          expect(options.depth).toBe(3);
          expect(options.inheritedMaxDepth).toBe(3);
          return {
            agent: 'scout',
            status: 'done',
            output: 'ok',
            tools: [],
            usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, contextTokens: 0 },
            startedAt: 1,
            elapsedMs: 2,
            isError: false,
            exitCode: 0,
            stderr: '',
          };
        },
      },
    );

    expect(registered).toHaveLength(1);
    await registered[0].execute(
      'call-1',
      { agent: 'scout', task: 'List files' },
      undefined,
      undefined,
      {
        cwd: '/repo',
      },
    );
  });

  test('does not show requested fork in the styled subagent call title', () => {
    const registered: any[] = [];

    registerSubagentTool(
      { registerTool: (tool: unknown) => registered.push(tool) },
      { agents: [agent] },
    );

    const rendered = registered[0]
      .renderCall({ agent: 'scout', task: 'List files', session: 'fork' }, testTheme, {
        expanded: false,
      })
      .render(120)
      .join('\n');

    expect(rendered).toContain('subagent scout List files');
    expect(rendered).not.toContain('subagent scout [fork]');
  });

  test('highlights expanded subagent call title and task body like collapsed preview', () => {
    const registered: any[] = [];

    registerSubagentTool(
      { registerTool: (tool: unknown) => registered.push(tool) },
      { agents: [agent] },
    );

    const rendered = registered[0]
      .renderCall({ agent: 'scout', task: 'Line one\nLine two' }, markerTheme, { expanded: true })
      .render(120)
      .join('\n');

    expect(rendered).toContain(
      '<toolTitle><bold>subagent</bold></toolTitle> <accent>scout</accent>',
    );
    expect(rendered).toContain('<dim>Line one');
    expect(rendered).toContain('Line two</dim>');
  });

  test('renders a blank line before result status in collapsed and expanded views', () => {
    const registered: any[] = [];
    const details: AgentResult = {
      agent: 'scout',
      status: 'done',
      output: 'ok',
      tools: [],
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, contextTokens: 0 },
      startedAt: 1,
      elapsedMs: 2,
      isError: false,
      exitCode: 0,
      stderr: '',
    };

    registerSubagentTool(
      { registerTool: (tool: unknown) => registered.push(tool) },
      { agents: [agent] },
    );

    const collapsed = registered[0]
      .renderResult({ content: [], details }, { expanded: false }, testTheme)
      .render(120)
      .map((line: string) => line.trimEnd());
    const expanded = registered[0]
      .renderResult({ content: [], details }, { expanded: true }, testTheme)
      .render(120)
      .map((line: string) => line.trimEnd());

    expect(collapsed[0]).toBe('');
    expect(collapsed[1]).toStartWith('✓ scout');
    expect(expanded[0]).toBe('');
    expect(expanded[1]).toStartWith('✓ scout');
  });

  test('refreshes running results on a timer and stops it once the run settles', () => {
    const registered: any[] = [];
    const running: AgentProgress = {
      agent: 'scout',
      status: 'running',
      output: '',
      tools: [],
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, contextTokens: 0 },
      startedAt: Date.now(),
      elapsedMs: 0,
    };
    const state: { elapsedInterval?: ReturnType<typeof setInterval> } = {};
    const context = { invalidate: () => undefined, state };

    registerSubagentTool(
      { registerTool: (tool: unknown) => registered.push(tool) },
      { agents: [agent] },
    );

    registered[0].renderResult(
      { content: [], details: running },
      { expanded: false },
      testTheme,
      context,
    );
    expect(state.elapsedInterval).toBeDefined();

    registered[0].renderResult(
      { content: [], details: { ...running, status: 'done' as const } },
      { expanded: false },
      testTheme,
      context,
    );
    expect(state.elapsedInterval).toBeUndefined();
  });

  test('keeps tool durations in the rendered tool rows', () => {
    const registered: any[] = [];
    const details: AgentProgress = {
      agent: 'scout',
      status: 'done',
      output: 'ok',
      tools: [
        {
          id: '1',
          name: 'read',
          args: { path: 'a.ts' },
          status: 'done',
          startedAt: 0,
          elapsedMs: 1200,
        },
      ],
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, contextTokens: 0 },
      startedAt: 0,
      elapsedMs: 2000,
    };

    registerSubagentTool(
      { registerTool: (tool: unknown) => registered.push(tool) },
      { agents: [agent] },
    );

    const collapsed = registered[0]
      .renderResult({ content: [], details }, { expanded: false }, testTheme)
      .render(120)
      .join('\n');
    const expanded = registered[0]
      .renderResult({ content: [], details }, { expanded: true }, markerTheme)
      .render(120)
      .join('\n');

    expect(collapsed).toContain('read a.ts · 1.2s');
    // 标题重建后仍得带上耗时，并且用 muted 弱化。
    expect(expanded).toContain('<accent>a.ts</accent><muted> · 1.2s</muted>');
  });

  test('indents nested subagent tool rows in the rendered view', () => {
    const registered: any[] = [];
    const details: AgentProgress = {
      agent: 'scout',
      status: 'running',
      output: '',
      tools: [
        {
          id: 'parent',
          name: 'subagent',
          args: { agent: { name: 'researcher', prompt: 'Research.' } },
          status: 'running',
          nested: {
            agent: 'researcher',
            status: 'running',
            output: '',
            tools: [
              { id: 'n1', name: 'webfetch', args: { url: 'https://example.com' }, status: 'done' },
            ],
            usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, contextTokens: 0 },
            startedAt: 0,
            elapsedMs: 1000,
          },
        },
      ],
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, contextTokens: 0 },
      startedAt: 0,
      elapsedMs: 1000,
    };

    registerSubagentTool(
      { registerTool: (tool: unknown) => registered.push(tool) },
      { agents: [agent] },
    );

    const rendered = registered[0]
      .renderResult({ content: [], details }, { expanded: false }, testTheme)
      .render(120)
      .join('\n');

    expect(rendered).toContain('  ▸ researcher');
    expect(rendered).toContain('    webfetch https://example.com');
  });

  test('renders setup warnings in the subagent tool details', () => {
    const registered: any[] = [];
    const details: AgentResult = {
      agent: 'scout',
      status: 'done',
      output: 'ok',
      tools: [],
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, contextTokens: 0 },
      startedAt: 1,
      elapsedMs: 2,
      warnings: ['skill not found: obsidian-*'],
      isError: false,
      exitCode: 0,
      stderr: '',
    };

    registerSubagentTool(
      { registerTool: (tool: unknown) => registered.push(tool) },
      { agents: [agent] },
    );

    const rendered = registered[0]
      .renderResult({ content: [], details }, { expanded: false }, testTheme)
      .render(120)
      .join('\n');

    expect(rendered).toContain('warning: skill not found: obsidian-*');
  });

  test('highlights collapsed hidden hint as dim and tool rows like renderCall titles', () => {
    const registered: any[] = [];
    const details: AgentResult = {
      agent: 'scout',
      status: 'done',
      output: 'ok',
      tools: [
        ...Array.from({ length: 24 }, (_, index) => ({
          id: `read-${index}`,
          name: 'read',
          args: { path: `old-${index}.md` },
          status: 'done' as const,
        })),
        {
          id: 'ls-1',
          name: 'ls',
          args: { path: '~/dev/playground/pi-playground/.pi/npm/node_modules/pi-subagents' },
          status: 'done' as const,
        },
        {
          id: 'grep-1',
          name: 'grep',
          args: {
            pattern: 'scrapling-api-guide|scrapling',
            path: '~/dev/playground/pi-playground',
            glob: '*.md',
            limit: 30,
          },
          status: 'done' as const,
        },
      ],
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, contextTokens: 0 },
      startedAt: 1,
      elapsedMs: 2,
      isError: false,
      exitCode: 0,
      stderr: '',
    };

    registerSubagentTool(
      { registerTool: (tool: unknown) => registered.push(tool) },
      { agents: [agent] },
    );

    const lines = registered[0]
      .renderResult({ content: [], details }, { expanded: false }, markerTheme)
      .render(1000)
      .map((line: string) => line.trimEnd());

    const hint = lines.find((line: string) => line.includes('earlier tool calls'));
    expect(hint).toStartWith('<dim>  ... (');
    expect(hint).toEndWith('</dim>');

    const ls = lines.find((line: string) => line.includes('pi-subagents'));
    expect(ls).toContain('  <toolTitle><bold>ls</bold></toolTitle>');
    expect(ls).toContain(
      '<accent>~/dev/playground/pi-playground/.pi/npm/node_modules/pi-subagents</accent>',
    );

    const grep = lines.find((line: string) => line.includes('scrapling-api-guide'));
    expect(grep).toContain(
      '<toolTitle><bold>grep</bold></toolTitle> <syntaxKeyword>/scrapling-api-guide|scrapling/</syntaxKeyword><dim> in </dim><accent>~/dev/playground/pi-playground</accent><muted> (*.md)</muted><toolOutput> limit 30</toolOutput>',
    );
  });

  test('highlights expanded tool rows while preserving markdown output rendering', () => {
    const registered: any[] = [];
    const details: AgentResult = {
      agent: 'scout',
      status: 'done',
      output: '# Report\n\nFinal **markdown** output.',
      tools: [
        {
          id: 'grep-1',
          name: 'grep',
          args: { pattern: 'TODO', path: '~/repo', glob: '*.ts', limit: 5 },
          status: 'done' as const,
        },
      ],
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, contextTokens: 0 },
      startedAt: 1,
      elapsedMs: 2,
      isError: false,
      exitCode: 0,
      stderr: '',
    };

    registerSubagentTool(
      { registerTool: (tool: unknown) => registered.push(tool) },
      { agents: [agent] },
    );

    const rendered = registered[0]
      .renderResult({ content: [], details }, { expanded: true }, markerTheme)
      .render(1000)
      .join('\n');

    expect(rendered).toContain(
      '<toolTitle><bold>grep</bold></toolTitle> <syntaxKeyword>/TODO/</syntaxKeyword><dim> in </dim><accent>~/repo</accent><muted> (*.ts)</muted><toolOutput> limit 5</toolOutput>',
    );
    expect(rendered).toContain('Report');
    expect(rendered).toContain('Final');
  });

  test('keeps expanded usage summary after markdown output', () => {
    const registered: any[] = [];
    const details: AgentResult = {
      agent: 'scout',
      status: 'done',
      output: '# Report\n\nFinal **markdown** output.',
      tools: [],
      usage: {
        input: 11600,
        output: 7100,
        cacheRead: 132700,
        cacheWrite: 0,
        cost: 0.004,
        contextTokens: 19000,
        contextWindow: 1000000,
      },
      startedAt: 1,
      elapsedMs: 2,
      isError: false,
      exitCode: 0,
      stderr: '',
    };

    registerSubagentTool(
      { registerTool: (tool: unknown) => registered.push(tool) },
      { agents: [agent] },
    );

    const lines = registered[0]
      .renderResult({ content: [], details }, { expanded: true }, testTheme)
      .render(1000)
      .map((line: string) => line.trimEnd());

    // 耗时固定收在最下面一行。
    expect(lines.at(-1)).toBe('Took 0.0s');
    expect(lines.at(-2)).toBe('1.9%/1m ↑11.6k ↓7.1k R132.7k $0.004');
    expect(lines.at(-3)).toBe('');
    expect(lines.findIndex((line: string) => line.includes('Final'))).toBeLessThan(
      lines.length - 3,
    );
  });

  test('wraps long paths instead of compacting them from the left', () => {
    const registered: any[] = [];
    const details: AgentResult = {
      agent: 'scout',
      status: 'done',
      output: 'ok',
      tools: [
        {
          id: 'read-long',
          name: 'read',
          args: {
            path: '~/dev/playground/pi-playground/.pi/npm/node_modules/pi-messenger/config/schema.ts',
            offset: 1,
            limit: 30,
          },
          status: 'done' as const,
        },
      ],
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, contextTokens: 0 },
      startedAt: 1,
      elapsedMs: 2,
      isError: false,
      exitCode: 0,
      stderr: '',
    };

    registerSubagentTool(
      { registerTool: (tool: unknown) => registered.push(tool) },
      { agents: [agent] },
    );

    const component = registered[0].renderResult(
      { content: [], details },
      { expanded: false },
      testTheme,
    );

    expect(component.render(140).join('\n')).toContain(
      'read ~/dev/playground/pi-playground/.pi/npm/node_modules/pi-messenger/config/schema.ts:1-30',
    );

    const narrow = component.render(64).join('\n');
    expect(narrow).toContain('read');
    expect(narrow).toContain('~/dev/playground/pi-playground/.pi/npm/node_modules/pi-messenger');
    expect(narrow).toContain('/config/schema.ts:1-30');
    expect(narrow).not.toContain('.../');
  });

  test('wraps very long file names without left compaction', () => {
    const registered: any[] = [];
    const details: AgentResult = {
      agent: 'scout',
      status: 'done',
      output: 'ok',
      tools: [
        {
          id: 'read-long-file',
          name: 'read',
          args: {
            path: '~/dev/playground/pi-playground/papers/(SIGGRAPH 2023) Learning Physics From Very Long Paper Title Final Version.md',
            offset: 1,
            limit: 20,
          },
          status: 'done' as const,
        },
      ],
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, contextTokens: 0 },
      startedAt: 1,
      elapsedMs: 2,
      isError: false,
      exitCode: 0,
      stderr: '',
    };

    registerSubagentTool(
      { registerTool: (tool: unknown) => registered.push(tool) },
      { agents: [agent] },
    );

    const rendered = registered[0]
      .renderResult({ content: [], details }, { expanded: false }, testTheme)
      .render(72)
      .join('\n');

    expect(rendered).toContain('read ~/dev/playground/pi-playground/papers/(SIGGRAPH 2023)');
    expect(rendered).toContain('Final Version.md:1-20');
    expect(rendered).not.toContain('read .../');
  });

  test('wraps collapsed tool log and hidden hint rows when width is narrow', () => {
    const registered: any[] = [];
    const details: AgentResult = {
      agent: 'scout',
      status: 'done',
      output:
        'Alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu.\n\nSecond paragraph stays visible.',
      tools: [
        ...Array.from({ length: 24 }, (_, index) => ({
          id: `read-${index}`,
          name: 'read',
          args: { path: `archive/very-long-directory-name/file-${index}.md` },
          status: 'done' as const,
        })),
        {
          id: 'bash-long',
          name: 'bash',
          args: {
            command:
              'width-aware-single-line-tool-rows bun test tests/subagent-render.test.ts --filter long-command',
          },
          status: 'done' as const,
        },
      ],
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, contextTokens: 0 },
      startedAt: 1,
      elapsedMs: 2,
      isError: false,
      exitCode: 0,
      stderr: '',
    };

    registerSubagentTool(
      { registerTool: (tool: unknown) => registered.push(tool) },
      { agents: [agent] },
    );

    const lines = registered[0]
      .renderResult({ content: [], details }, { expanded: false }, testTheme)
      .render(36)
      .map((line: string) => line.trimEnd());

    const rendered = lines.join('\n');
    expect(rendered).toContain('earlier tool calls');
    expect(rendered).toContain('expand');

    expect(rendered).toContain('width-aware');
    expect(rendered).toContain('long-command');
    expect(rendered).not.toContain('.../');

    expect(lines.some((line: string) => line.includes('Alpha beta gamma'))).toBe(true);
    expect(lines.some((line: string) => line.includes('iota kappa lambda'))).toBe(true);
  });

  test('registers subagent and executes the requested agent task', async () => {
    const registered: any[] = [];
    const expected: AgentResult = {
      agent: 'scout',
      status: 'done',
      output: 'scouted',
      tools: [],
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, contextTokens: 0 },
      startedAt: 1,
      elapsedMs: 2,
      isError: false,
      exitCode: 0,
      stderr: '',
    };

    registerSubagentTool(
      { registerTool: (tool: unknown) => registered.push(tool) },
      {
        agents: [agent],
        env: {},
        run: async (options) => {
          expect(options.agent).toBe(agent);
          expect(options.task).toBe('List files');
          expect(options.cwd).toBe('/repo');
          expect(options.availableAgents).toEqual(['scout']);
          return expected;
        },
      },
    );

    expect(registered).toHaveLength(1);
    expect(registered[0].name).toBe('subagent');

    const result = await registered[0].execute(
      'call-1',
      { agent: 'scout', task: 'List files' },
      undefined,
      undefined,
      {
        cwd: '/repo',
      },
    );

    expect(result).toEqual({
      content: [{ type: 'text', text: 'scouted' }],
      details: expected,
      isError: false,
    });
  });

  test('coalesces concurrent running progress updates into a shared refresh window', async () => {
    const registered: any[] = [];
    let release: (() => void) | undefined;
    const completion = new Promise<void>((resolve) => {
      release = resolve;
    });
    const updates: Array<{ details: AgentProgress }> = [];

    registerSubagentTool(
      { registerTool: (tool: unknown) => registered.push(tool) },
      {
        agents: [agent],
        run: async (options) => {
          const running: AgentProgress = {
            agent: options.task,
            status: 'running',
            output: 'first update',
            tools: [],
            usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, contextTokens: 0 },
            startedAt: 1,
            elapsedMs: 1,
          };
          options.onProgress?.(running);
          options.onProgress?.({ ...running, output: 'latest update', elapsedMs: 2 });
          await completion;
          return {
            ...running,
            status: 'done',
            output: 'done',
            isError: false,
            exitCode: 0,
            stderr: '',
          };
        },
      },
    );

    const executions = ['call-1', 'call-2', 'call-3'].map((toolCallId) =>
      registered[0].execute(
        toolCallId,
        { agent: 'scout', task: toolCallId },
        undefined,
        (update: { details: AgentProgress }) => updates.push(update),
        { cwd: '/repo' },
      ),
    );

    await new Promise<void>((resolve) => setTimeout(resolve, 25));
    expect(updates).toHaveLength(0);

    await new Promise<void>((resolve) => setTimeout(resolve, 125));
    expect(updates).toHaveLength(3);
    expect(updates.map((update) => update.details.output)).toEqual([
      'latest update',
      'latest update',
      'latest update',
    ]);

    release?.();
    await Promise.all(executions);
  });

  test('publishes terminal progress without waiting for the shared refresh window', async () => {
    const registered: any[] = [];
    const updates: Array<{ details: AgentProgress }> = [];
    const result: AgentResult = {
      agent: 'scout',
      status: 'done',
      output: 'done',
      tools: [],
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, contextTokens: 0 },
      startedAt: 1,
      elapsedMs: 2,
      isError: false,
      exitCode: 0,
      stderr: '',
    };

    registerSubagentTool(
      { registerTool: (tool: unknown) => registered.push(tool) },
      {
        agents: [agent],
        run: async (options) => {
          options.onProgress?.(result);
          return result;
        },
      },
    );

    await registered[0].execute(
      'call-1',
      { agent: 'scout', task: 'Finish immediately' },
      undefined,
      (update: { details: AgentProgress }) => updates.push(update),
      { cwd: '/repo' },
    );

    expect(updates).toHaveLength(1);
    expect(updates[0]?.details).toBe(result);
  });

  test('passes only requested agent allowedAgents as child availableAgents', async () => {
    const registered: any[] = [];
    const worker: AgentConfig = {
      ...agent,
      name: 'worker',
      allowedAgents: ['scout'],
    };
    const writer: AgentConfig = { ...agent, name: 'writer' };

    registerSubagentTool(
      { registerTool: (tool: unknown) => registered.push(tool) },
      {
        agents: [agent, worker, writer],
        env: {},
        run: async (options) => {
          expect(options.agent).toBe(worker);
          expect(options.availableAgents).toEqual(['scout']);
          return {
            agent: 'worker',
            status: 'done',
            output: 'worked',
            tools: [],
            usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, contextTokens: 0 },
            startedAt: 1,
            elapsedMs: 2,
            isError: false,
            exitCode: 0,
            stderr: '',
          };
        },
      },
    );

    await registered[0].execute(
      'call-1',
      { agent: 'worker', task: 'Delegate' },
      undefined,
      undefined,
      { cwd: '/repo' },
    );
  });

  test('includes available subagents and session selection guidance in promptGuidelines', () => {
    const registered: any[] = [];
    const reviewer: AgentConfig = { ...agent, name: 'reviewer' };

    registerSubagentTool(
      { registerTool: (tool: unknown) => registered.push(tool) },
      { agents: [agent, reviewer] },
    );

    expect(registered[0].promptGuidelines).toEqual([
      'Available subagents: reviewer, scout',
      'For a one-off role, pass an inline agent object with a prompt. Keep the task separate.',
      'Use session: "fork" when the delegated task depends on the current conversation, prior discussion, or parent session history. Use the default session: "none" for self-contained tasks.',
    ]);
  });

  test('offers inline delegation and renders its name even without presets', () => {
    const registered: any[] = [];

    registerSubagentTool(
      { registerTool: (tool: unknown) => registered.push(tool) },
      { agents: [] },
    );

    const tool = registered[0];
    expect(tool.promptGuidelines[0]).toContain('inline agent');
    const render = (name?: string) =>
      tool
        .renderCall({ agent: { name, prompt: 'Role instructions' }, task: 'Review' }, testTheme, {
          expanded: false,
        })
        .render(120)
        .join('')
        .trim();
    expect(render()).toBe('subagent inline Review');
    expect(render('test reviewer')).toBe('subagent test reviewer Review');
  });

  test('promptGuidelines respects an explicit session allowlist', () => {
    const registered: any[] = [];
    const writer: AgentConfig = { ...agent, name: 'writer' };

    registerSubagentTool(
      { registerTool: (tool: unknown) => registered.push(tool) },
      { agents: [agent, writer], allowedAgents: ['writer'] },
    );

    expect(registered[0].promptGuidelines).toEqual([
      'Available subagents: writer',
      'Use session: "fork" when the delegated task depends on the current conversation, prior discussion, or parent session history. Use the default session: "none" for self-contained tasks.',
    ]);
  });

  test('promptGuidelines respects PI_SUBAGENT_ALLOWED filtering', () => {
    const registered: any[] = [];
    const writer: AgentConfig = { ...agent, name: 'writer' };

    registerSubagentTool(
      { registerTool: (tool: unknown) => registered.push(tool) },
      {
        agents: [agent, writer],
        env: { PI_SUBAGENT_ALLOWED: 'scout' },
      },
    );

    expect(registered[0].promptGuidelines).toEqual([
      'Available subagents: scout',
      'Use session: "fork" when the delegated task depends on the current conversation, prior discussion, or parent session history. Use the default session: "none" for self-contained tasks.',
    ]);
  });

  test('promptGuidelines is undefined when PI_SUBAGENT_ALLOWED filters out all agents', () => {
    const registered: any[] = [];

    registerSubagentTool(
      { registerTool: (tool: unknown) => registered.push(tool) },
      {
        agents: [agent],
        env: { PI_SUBAGENT_ALLOWED: 'nonexistent' },
      },
    );

    expect(registered[0].promptGuidelines).toBeUndefined();
  });
});
