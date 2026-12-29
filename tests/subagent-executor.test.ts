import { describe, expect, test } from 'bun:test';
import * as path from 'node:path';
import { ModelRuntime } from '@earendil-works/pi-coding-agent';
import {
  resolvePiEntryPoint,
  runSubagent,
  type AgentProgress,
} from '../extensions/subagent-executor.ts';
import type { AgentConfig } from '../extensions/agent-loader.ts';

const baseAgent: AgentConfig = {
  name: 'scout',
  description: 'Scout',
  tools: ['read', 'grep'],
  models: ['anthropic/claude-haiku-4-5'],
  thinking: 'low',
  systemPromptMode: 'replace-all',
  maxDepth: 3,
  debug: false,
  prompt: 'You scout code.',
  source: 'global',
  filePath: '/agents/scout.md',
};

describe('resolvePiEntryPoint', () => {
  test('reuses the current Pi script instead of resolving the peer dependency', () => {
    const resolution = resolvePiEntryPoint({
      currentScript: '/opt/pi/bin/pi',
      execPath: '/usr/local/bin/node',
      fileExists: (filePath) => filePath === '/opt/pi/bin/pi',
    });

    expect(resolution).toEqual({ command: '/usr/local/bin/node', entryPoint: '/opt/pi/bin/pi' });
  });

  test('uses a compiled Pi binary directly when no script is available', () => {
    const resolution = resolvePiEntryPoint({
      execPath: '/opt/pi/pi',
      fileExists: () => false,
    });

    expect(resolution).toEqual({ command: '/opt/pi/pi', entryPoint: null });
  });

  test('falls back to pi on PATH when running under a generic runtime', () => {
    const resolution = resolvePiEntryPoint({
      currentScript: '/$bunfs/root/cli.js',
      execPath: '/usr/local/bin/bun',
      fileExists: () => true,
    });

    expect(resolution).toEqual({ command: 'pi', entryPoint: null });
  });
});

describe('runSubagent', () => {
  test('runs pi with isolated prompt, selected tools, model, and thinking level', async () => {
    const calls: Array<{ command: string; args: string[]; cwd: string; env: NodeJS.ProcessEnv }> =
      [];

    const result = await runSubagent({
      agent: baseAgent,
      task: 'List files',
      cwd: '/repo',
      tempRoot: '/tmp/pi-subagents-test',
      agentDir: '/root/.pi/agent',
      resolvePi: async () => ({ command: '/usr/local/bin/node', entryPoint: '/pi/dist/cli.js' }),
      fs: {
        makeTempDir: async () => '/tmp/pi-subagents-test/run-1',
        writeFile: async () => undefined,
        removeDir: async () => undefined,
      },
      runner: async (invocation, handlers) => {
        calls.push(invocation);
        handlers.stdout(
          JSON.stringify({
            type: 'message_end',
            message: { role: 'assistant', content: [{ type: 'text', text: 'done' }] },
          }) + '\n',
        );
        return { exitCode: 0 };
      },
    });

    expect(result.output).toBe('done');
    expect(result.isError).toBe(false);
    expect(result.session).toEqual({ requested: 'none', effective: 'none' });
    expect(calls).toHaveLength(1);
    expect(calls[0].command).toBe('/usr/local/bin/node');
    expect(calls[0].args).toEqual([
      '/pi/dist/cli.js',
      '--mode',
      'json',
      '-p',
      '--no-skills',
      '--no-prompt-templates',
      '-e',
      expect.stringMatching(/extensions\/index\.ts$/),
      '--no-context-files',
      '--model',
      'anthropic/claude-haiku-4-5',
      '--thinking',
      'low',
      '--tools',
      'read,grep',
      '--session-dir',
      '/root/.pi/agent/sessions/--repo--/subagents',
      'Task: List files',
    ]);
    expect(calls[0].cwd).toBe('/repo');
    expect(calls[0].env.PI_SUBAGENT_DEPTH).toBe('1');
    expect(calls[0].env.PI_SUBAGENT_MAX_DEPTH).toBe('3');
    expect(calls[0].env.PI_SUBAGENT_NAME).toBe('scout');
    expect(calls[0].env.PI_SUBAGENT_PROFILE).toBe(
      '/tmp/pi-subagents-test/run-1/agent-profile.json',
    );
    expect(calls[0].env.PI_SUBAGENT_SYSTEM_PROMPT_MODE).toBe('replace-all');
    expect(calls[0].env.PI_SUBAGENT_SESSION).toBe('none');
    expect(calls[0].env.PI_SUBAGENT_DEBUG).toBe('false');
  });

  test('passes a caller thinking level in place of the profile default', async () => {
    let args: string[] = [];
    await runSubagent({
      agent: baseAgent,
      thinking: 'high',
      task: 'List files',
      cwd: '/repo',
      tempRoot: '/tmp/pi-subagents-test',
      agentDir: '/root/.pi/agent',
      resolvePi: async () => ({ command: 'pi', entryPoint: null }),
      fs: {
        makeTempDir: async () => '/tmp/pi-subagents-test/run-1',
        writeFile: async () => undefined,
        removeDir: async () => undefined,
      },
      runner: async (invocation) => {
        args = invocation.args;
        return { exitCode: 0 };
      },
    });
    expect(args[args.indexOf('--thinking') + 1]).toBe('high');
  });

  test('limits the child max depth by its own budget and the inherited limit', async () => {
    const maxDepthFor = async (options: {
      maxDepth: number;
      depth: number;
      inheritedMaxDepth?: number;
    }) => {
      let env: NodeJS.ProcessEnv = {};
      await runSubagent({
        agent: { ...baseAgent, maxDepth: options.maxDepth },
        task: 'List files',
        cwd: '/repo',
        depth: options.depth,
        inheritedMaxDepth: options.inheritedMaxDepth,
        resolvePi: async () => ({ command: 'pi', entryPoint: null }),
        fs: {
          makeTempDir: async () => '/tmp/pi-subagents-test/run-depth',
          writeFile: async () => undefined,
          removeDir: async () => undefined,
        },
        runner: async (invocation, handlers) => {
          env = invocation.env;
          handlers.stdout(
            JSON.stringify({
              type: 'message_end',
              message: { role: 'assistant', content: [{ type: 'text', text: 'done' }] },
            }) + '\n',
          );
          return { exitCode: 0 };
        },
      });
      return env.PI_SUBAGENT_MAX_DEPTH;
    };

    // 第 2 层的代理按自己的 maxDepth 还能向下 10 层，但祖先只留了 1 层。
    expect(await maxDepthFor({ maxDepth: 10, depth: 2, inheritedMaxDepth: 1 })).toBe('1');
    // maxDepth 从代理自身层级算起：第 2 层的 maxDepth: 1 仍能派发一层。
    expect(await maxDepthFor({ maxDepth: 1, depth: 2, inheritedMaxDepth: 10 })).toBe('2');
  });

  test('runs pi with a forked session file when session is fork', async () => {
    const calls: Array<{ args: string[]; env: NodeJS.ProcessEnv }> = [];

    const result = await runSubagent({
      agent: baseAgent,
      task: 'Use parent context',
      cwd: '/repo',
      tempRoot: '/tmp/pi-subagents-test',
      agentDir: '/root/.pi/agent',
      session: { requested: 'fork', effective: 'fork', file: '/sessions/subagents/fork.jsonl' },
      resolvePi: async () => ({ command: '/usr/local/bin/node', entryPoint: '/pi/dist/cli.js' }),
      fs: {
        makeTempDir: async () => '/tmp/pi-subagents-test/run-fork',
        writeFile: async () => undefined,
        removeDir: async () => undefined,
      },
      runner: async (invocation, handlers) => {
        calls.push({ args: invocation.args, env: invocation.env });
        handlers.stdout(
          JSON.stringify({
            type: 'message_end',
            message: { role: 'assistant', content: [{ type: 'text', text: 'forked' }] },
          }) + '\n',
        );
        return { exitCode: 0 };
      },
    });

    expect(result.session).toEqual({
      requested: 'fork',
      effective: 'fork',
      file: '/sessions/subagents/fork.jsonl',
    });
    expect(calls[0].args).toContain('--session-dir');
    expect(calls[0].args).toContain('/root/.pi/agent/sessions/--repo--/subagents');
    expect(calls[0].args).toContain('--session');
    expect(calls[0].args).toContain('/sessions/subagents/fork.jsonl');
    expect(calls[0].env.PI_SUBAGENT_SESSION).toBe('fork');
  });

  test('replace mode keeps context files while replacing pi default prompt', async () => {
    const calls: Array<{ args: string[]; env: NodeJS.ProcessEnv }> = [];

    await runSubagent({
      agent: { ...baseAgent, systemPromptMode: 'replace' },
      task: 'List files',
      cwd: '/repo',
      tempRoot: '/tmp/pi-subagents-test',
      resolvePi: async () => ({ command: '/usr/local/bin/node', entryPoint: '/pi/dist/cli.js' }),
      fs: {
        makeTempDir: async () => '/tmp/pi-subagents-test/run-replace',
        writeFile: async () => undefined,
        removeDir: async () => undefined,
      },
      runner: async (invocation, handlers) => {
        calls.push({ args: invocation.args, env: invocation.env });
        handlers.stdout(
          JSON.stringify({
            type: 'message_end',
            message: { role: 'assistant', content: [{ type: 'text', text: 'ok' }] },
          }) + '\n',
        );
        return { exitCode: 0 };
      },
    });

    expect(calls[0].args).toContain('-e');
    expect(calls[0].args).not.toContain('--no-context-files');
    expect(calls[0].env.PI_SUBAGENT_SYSTEM_PROMPT_MODE).toBe('replace');
  });

  test('truncates oversized output and writes the complete output to a readable temp file', async () => {
    const writes: Array<{ filePath: string; content: string }> = [];
    const output = `${'A'.repeat(20 * 1024)}${'B'.repeat(60 * 1024)}TAIL`;

    const result = await runSubagent({
      agent: baseAgent,
      task: 'Generate large report',
      cwd: '/repo',
      tempRoot: '/tmp/pi-subagents-test',
      outputArchiveDir: '/tmp/pi-subagents-output',
      agentDir: '/root/.pi/agent',
      resolvePi: async () => ({ command: '/usr/local/bin/node', entryPoint: '/pi/dist/cli.js' }),
      fs: {
        makeTempDir: async () => '/tmp/pi-subagents-test/run-large-output',
        writeFile: async (filePath, content) => {
          writes.push({ filePath, content });
        },
        removeDir: async () => undefined,
      },
      now: () => 1234,
      runner: async (_invocation, handlers) => {
        handlers.stdout(
          JSON.stringify({
            type: 'message_end',
            message: { role: 'assistant', content: [{ type: 'text', text: output }] },
          }) + '\n',
        );
        return { exitCode: 0 };
      },
    });

    expect(result.output).not.toContain('A'.repeat(1000));
    expect(result.output).toContain('B'.repeat(1000));
    expect(result.output).toContain('TAIL');
    expect(result.output).toContain('[Output truncated:');
    expect(result.output).toContain('/tmp/pi-subagents-output/scout-1234-output.md');
    expect(writes).toContainEqual({
      filePath: '/tmp/pi-subagents-output/scout-1234-output.md',
      content: output,
    });
  });

  test('aggregates usage and context window from assistant messages', async () => {
    const result = await runSubagent({
      agent: baseAgent,
      task: 'Report usage',
      cwd: '/repo',
      tempRoot: '/tmp/pi-subagents-test',
      resolvePi: async () => ({ command: '/usr/local/bin/node', entryPoint: '/pi/dist/cli.js' }),
      fs: {
        makeTempDir: async () => '/tmp/pi-subagents-test/run-usage',
        writeFile: async () => undefined,
        removeDir: async () => undefined,
      },
      runner: async (_invocation, handlers) => {
        handlers.stdout(
          JSON.stringify({
            type: 'message_end',
            message: {
              role: 'assistant',
              model: 'anthropic/claude-sonnet-4-6',
              usage: {
                input: 100,
                output: 20,
                cacheRead: 3,
                cacheWrite: 4,
                totalTokens: 70,
                contextWindow: 100,
                cost: { total: 0.1234 },
              },
              content: [{ type: 'text', text: 'usage reported' }],
            },
          }) + '\n',
        );
        return { exitCode: 0 };
      },
    });

    expect(result.model).toBe('anthropic/claude-sonnet-4-6');
    expect(result.usage).toEqual({
      input: 100,
      output: 20,
      cacheRead: 3,
      cacheWrite: 4,
      cost: 0.1234,
      contextTokens: 70,
      contextWindow: 100,
    });
  });

  test('looks up context windows through the Pi 0.87 ModelRuntime registry', async () => {
    const result = await runSubagent({
      agent: { ...baseAgent, models: ['deepseek/deepseek-flash'] },
      task: 'Report usage',
      cwd: '/repo',
      tempRoot: '/tmp/pi-subagents-test',
      resolvePi: async () => ({ command: '/usr/local/bin/node', entryPoint: '/pi/dist/cli.js' }),
      fs: {
        makeTempDir: async () => '/tmp/pi-subagents-test/run-model-runtime',
        writeFile: async () => undefined,
        removeDir: async () => undefined,
      },
      runner: async (_invocation, handlers) => {
        handlers.stdout(
          JSON.stringify({
            type: 'message_end',
            message: {
              role: 'assistant',
              provider: 'deepseek',
              model: 'deepseek-flash',
              usage: { input: 100, output: 20, totalTokens: 70 },
              content: [{ type: 'text', text: 'usage reported' }],
            },
          }) + '\n',
        );
        return { exitCode: 0 };
      },
    });

    expect(result.usage.contextWindow).toBe(1_000_000);
  });

  test('disposes the model runtime and keeps the result when that fails', async () => {
    const events: string[] = [];
    const originalCreate = ModelRuntime.create;
    ModelRuntime.create = async (options) =>
      Object.assign(await originalCreate.call(ModelRuntime, options), {
        dispose: async () => {
          events.push('dispose');
          throw new Error('dispose failed');
        },
      });

    try {
      const result = await runSubagent({
        agent: baseAgent,
        task: 'List files',
        cwd: '/repo',
        tempRoot: '/tmp/pi-subagents-test',
        resolvePi: async () => ({ command: '/usr/local/bin/node', entryPoint: '/pi/dist/cli.js' }),
        fs: {
          makeTempDir: async () => '/tmp/pi-subagents-test/run-dispose',
          writeFile: async () => undefined,
          removeDir: async () => {
            events.push('removeDir');
          },
        },
        runner: async (_invocation, handlers) => {
          events.push('run');
          handlers.stdout(
            JSON.stringify({
              type: 'message_end',
              message: { role: 'assistant', content: [{ type: 'text', text: 'done' }] },
            }) + '\n',
          );
          return { exitCode: 0 };
        },
      });

      expect(result).toMatchObject({ isError: false, output: 'done' });
      expect(events).toEqual(['run', 'dispose', 'removeDir']);
    } finally {
      ModelRuntime.create = originalCreate;
    }
  });

  test('uses aggregate usage from agent_end messages when available', async () => {
    const result = await runSubagent({
      agent: baseAgent,
      task: 'Report usage',
      cwd: '/repo',
      tempRoot: '/tmp/pi-subagents-test',
      resolvePi: async () => ({ command: '/usr/local/bin/node', entryPoint: '/pi/dist/cli.js' }),
      fs: {
        makeTempDir: async () => '/tmp/pi-subagents-test/run-agent-end-usage',
        writeFile: async () => undefined,
        removeDir: async () => undefined,
      },
      runner: async (_invocation, handlers) => {
        handlers.stdout(
          JSON.stringify({
            type: 'agent_end',
            messages: [
              {
                role: 'assistant',
                model: 'deepseek/deepseek-v4-flash',
                usage: {
                  input: 100,
                  output: 20,
                  cacheRead: 1000,
                  cacheWrite: 0,
                  totalTokens: 50,
                  contextWindow: 100,
                  cost: { total: 0.1 },
                },
                content: [{ type: 'text', text: 'tool turn' }],
              },
              {
                role: 'assistant',
                model: 'deepseek/deepseek-v4-flash',
                usage: {
                  input: 300,
                  output: 40,
                  cacheRead: 2000,
                  cacheWrite: 5,
                  totalTokens: 60,
                  contextWindow: 100,
                  cost: { total: 0.2 },
                },
                content: [{ type: 'text', text: 'final' }],
              },
            ],
          }) + '\n',
        );
        return { exitCode: 0 };
      },
    });

    expect(result.model).toBe('deepseek/deepseek-v4-flash');
    expect(result.isError).toBe(false);
    expect(result.output).toBe('final');
    expect(result.usage).toEqual({
      input: 400,
      output: 60,
      cacheRead: 3000,
      cacheWrite: 5,
      cost: 0.30000000000000004,
      contextTokens: 60,
      contextWindow: 100,
    });
  });

  test('attaches nested subagent progress to the launching tool from update events', async () => {
    const updates: any[] = [];
    const nested = {
      agent: 'researcher',
      status: 'running',
      output: 'researching',
      tools: [],
      usage: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0, cost: 0, contextTokens: 0 },
      startedAt: 1,
      elapsedMs: 2,
    };

    await runSubagent({
      agent: baseAgent,
      task: 'Delegate',
      cwd: '/repo',
      tempRoot: '/tmp/pi-subagents-test',
      resolvePi: async () => ({ command: '/usr/local/bin/node', entryPoint: '/pi/dist/cli.js' }),
      fs: {
        makeTempDir: async () => '/tmp/pi-subagents-test/run-nested',
        writeFile: async () => undefined,
        removeDir: async () => undefined,
      },
      onProgress: (progress) => updates.push(progress),
      runner: async (_invocation, handlers) => {
        handlers.stdout(
          JSON.stringify({
            type: 'tool_execution_start',
            toolCallId: 'sub-1',
            toolName: 'subagent',
            args: { agent: 'researcher' },
          }) + '\n',
        );
        handlers.stdout(
          JSON.stringify({
            type: 'tool_execution_update',
            toolCallId: 'sub-1',
            toolName: 'subagent',
            partialResult: { details: nested },
          }) + '\n',
        );
        handlers.stdout(
          JSON.stringify({
            type: 'message_end',
            message: { role: 'assistant', content: [{ type: 'text', text: 'done' }] },
          }) + '\n',
        );
        return { exitCode: 0 };
      },
    });

    expect(updates.some((update) => update.tools[0]?.nested?.agent === 'researcher')).toBe(true);
  });

  test('isolates snapshots and keeps the first matching call across late updates', async () => {
    const updates: AgentProgress[] = [];
    let clock = 0;
    const result = await runSubagent({
      agent: baseAgent,
      task: 'Track calls',
      cwd: '/repo',
      now: () => clock,
      resolvePi: () => ({ command: 'unused', entryPoint: null }),
      fs: {
        makeTempDir: async () => '/tmp/pi-subagents-test/run-snapshots',
        writeFile: async () => undefined,
        removeDir: async () => undefined,
      },
      onProgress: (progress) => updates.push(progress),
      runner: async (_, handlers) => {
        const send = (event: string, toolCallId?: string | number, output?: string) => {
          clock += 10;
          handlers.stdout(
            JSON.stringify({
              type: `tool_execution_${event}`,
              toolCallId,
              partialResult: output && { details: { agent: 'child', status: 'running', output } },
            }) + '\n',
          );
        };
        send('start');
        send('start', 0);
        send('end');
        send('end', '0');
        send('update', 'unknown', 'ignored');
        send('update', 0, 'late');
        send('end', 0);
        handlers.stdout('{"type":"message_end","message":{"role":"assistant","content":"ok"}}\n');
        return { exitCode: 0 };
      },
    });

    const [first, second, missing, ended, unknown, late] = updates.map((p) => p.tools);
    expect(first).toHaveLength(1);
    expect(second.map((tool) => tool.id)).toEqual(['0', '0']);
    expect(missing.map((tool) => tool.status)).toEqual(['running', 'running']);
    expect(ended[0].elapsedMs).toBe(30);
    expect(ended[1].elapsedMs).toBe(20);
    expect(unknown[1].elapsedMs).toBe(30);
    expect(unknown).not.toBe(ended);
    expect(unknown[0]).toBe(ended[0]);
    expect(Object.isFrozen(ended[0])).toBe(true);
    expect(ended[0].nested).toBeUndefined();
    expect(late[0].nested?.output).toBe('late');
    expect(late[0].elapsedMs).toBe(30);
    expect(result.tools[0].elapsedMs).toBe(60);
    expect(result.tools[1].status).toBe('running');
    expect(result.tools[1].nested).toBeUndefined();
  });

  test('records per-tool durations and freezes them when a tool ends', async () => {
    const updates: any[] = [];
    let clock = 1000;

    await runSubagent({
      agent: baseAgent,
      task: 'Measure tools',
      cwd: '/repo',
      tempRoot: '/tmp/pi-subagents-test',
      now: () => (clock += 500),
      resolvePi: async () => ({ command: '/usr/local/bin/node', entryPoint: '/pi/dist/cli.js' }),
      fs: {
        makeTempDir: async () => '/tmp/pi-subagents-test/run-durations',
        writeFile: async () => undefined,
        removeDir: async () => undefined,
      },
      onProgress: (progress) => updates.push(progress),
      runner: async (_invocation, handlers) => {
        handlers.stdout(
          JSON.stringify({
            type: 'tool_execution_start',
            toolCallId: 't1',
            toolName: 'read',
            args: { path: 'a.ts' },
          }) + '\n',
        );
        handlers.stdout(
          JSON.stringify({ type: 'tool_execution_end', toolCallId: 't1', toolName: 'read' }) + '\n',
        );
        handlers.stdout(
          JSON.stringify({
            type: 'message_end',
            message: { role: 'assistant', content: [{ type: 'text', text: 'ok' }] },
          }) + '\n',
        );
        return { exitCode: 0 };
      },
    });

    const running = updates.find((update) => update.tools[0]?.status === 'running');
    expect(typeof running.tools[0].startedAt).toBe('number');
    expect(running.tools[0].elapsedMs).toBeGreaterThan(0);

    const finished = updates.filter((update) => update.tools[0]?.status === 'done');
    expect(finished.length).toBeGreaterThan(1);
    // 结束后的快照不能再把耗时算下去。
    expect(finished.at(-1)!.tools[0].elapsedMs).toBe(finished[0].tools[0].elapsedMs);
    expect(finished[0].tools[0].elapsedMs).toBeGreaterThan(running.tools[0].elapsedMs);
  });

  test('skips non-json stdout lines and returns an error result for non-zero exit', async () => {
    const result = await runSubagent({
      agent: baseAgent,
      task: 'Fail politely',
      cwd: '/repo',
      tempRoot: '/tmp/pi-subagents-test',
      resolvePi: async () => ({ command: '/usr/local/bin/node', entryPoint: '/pi/dist/cli.js' }),
      fs: {
        makeTempDir: async () => '/tmp/pi-subagents-test/run-nonzero',
        writeFile: async () => undefined,
        removeDir: async () => undefined,
      },
      runner: async (_invocation, handlers) => {
        handlers.stdout('not json\n');
        handlers.stderr('boom');
        return { exitCode: 2 };
      },
    });

    expect(result.isError).toBe(true);
    expect(result.exitCode).toBe(2);
    expect(result.output).toBe('boom');
  });

  test('returns an assistant-turn API error even when pi exits successfully', async () => {
    const updates: any[] = [];
    const result = await runSubagent({
      agent: baseAgent,
      task: 'Classify images',
      cwd: '/repo',
      tempRoot: '/tmp/pi-subagents-test',
      resolvePi: async () => ({ command: '/usr/local/bin/node', entryPoint: '/pi/dist/cli.js' }),
      fs: {
        makeTempDir: async () => '/tmp/pi-subagents-test/run-assistant-error',
        writeFile: async () => undefined,
        removeDir: async () => undefined,
      },
      onProgress: (progress) => updates.push(progress),
      runner: async (_invocation, handlers) => {
        handlers.stdout(
          JSON.stringify({
            type: 'message_end',
            message: {
              role: 'toolResult',
              content: [{ type: 'text', text: 'Read image file [image/png]' }],
            },
          }) + '\n',
        );
        handlers.stdout(
          JSON.stringify({
            type: 'message_end',
            message: {
              role: 'assistant',
              stopReason: 'error',
              errorMessage: 'OpenAI API error (400): image is too small.',
              content: [],
            },
          }) + '\n',
        );
        return { exitCode: 0 };
      },
    });

    expect(result.isError).toBe(true);
    expect(result.exitCode).toBe(0);
    expect(result.status).toBe('error');
    expect(result.output).toBe('OpenAI API error (400): image is too small.');
    expect(updates.at(-1)?.status).toBe('error');
  });

  test('fails instead of returning stale text when the final assistant turn is empty', async () => {
    const result = await runSubagent({
      agent: baseAgent,
      task: 'Classify images',
      cwd: '/repo',
      tempRoot: '/tmp/pi-subagents-test',
      resolvePi: async () => ({ command: '/usr/local/bin/node', entryPoint: '/pi/dist/cli.js' }),
      fs: {
        makeTempDir: async () => '/tmp/pi-subagents-test/run-empty-final-output',
        writeFile: async () => undefined,
        removeDir: async () => undefined,
      },
      runner: async (_invocation, handlers) => {
        handlers.stdout(
          JSON.stringify({
            type: 'message_end',
            message: {
              role: 'assistant',
              content: [{ type: 'text', text: 'Let me read the images first.' }],
            },
          }) + '\n',
        );
        handlers.stdout(
          JSON.stringify({
            type: 'message_end',
            message: { role: 'assistant', stopReason: 'end', content: [] },
          }) + '\n',
        );
        return { exitCode: 0 };
      },
    });

    expect(result.isError).toBe(true);
    expect(result.status).toBe('error');
    expect(result.output).toBe('Subagent produced no final text output.');
  });

  test('cleans up the temp directory and returns a friendly error when spawn fails', async () => {
    const removed: string[] = [];

    const result = await runSubagent({
      agent: baseAgent,
      task: 'Crash',
      cwd: '/repo',
      tempRoot: '/tmp/pi-subagents-test',
      resolvePi: async () => ({ command: '/missing/node', entryPoint: '/pi/dist/cli.js' }),
      fs: {
        makeTempDir: async () => '/tmp/pi-subagents-test/run-crash',
        writeFile: async () => undefined,
        removeDir: async (dir) => {
          removed.push(dir);
        },
      },
      runner: async () => {
        throw new Error('spawn ENOENT');
      },
    });

    expect(result.isError).toBe(true);
    expect(result.output).toBe('spawn ENOENT');
    expect(removed).toEqual(['/tmp/pi-subagents-test/run-crash']);
  });

  test('writes isolated prompt and passes allowed env even without subagent tool', async () => {
    const calls: Array<{ env: NodeJS.ProcessEnv }> = [];
    const writes: Array<{ filePath: string; content: string }> = [];

    await runSubagent({
      agent: { ...baseAgent, allowedAgents: ['scout'] },
      task: 'List files',
      cwd: '/repo',
      tempRoot: '/tmp/pi-subagents-test',
      agentDir: '/root/.pi/agent',
      resolvePi: async () => ({ command: '/usr/local/bin/node', entryPoint: '/pi/dist/cli.js' }),
      fs: {
        makeTempDir: async () => '/tmp/pi-subagents-test/run-no-allowed',
        writeFile: async (filePath, content) => {
          writes.push({ filePath, content });
        },
        removeDir: async () => undefined,
      },
      runner: async (invocation, handlers) => {
        calls.push({ env: invocation.env });
        handlers.stdout(
          JSON.stringify({
            type: 'message_end',
            message: { role: 'assistant', content: [{ type: 'text', text: 'ok' }] },
          }) + '\n',
        );
        return { exitCode: 0 };
      },
    });

    expect(
      JSON.parse(writes.find((write) => write.filePath.endsWith('agent-profile.json'))!.content),
    ).toMatchObject({ prompt: 'You scout code.' });
    expect(calls[0].env.PI_SUBAGENT_ALLOWED).toBe('scout');
  });

  test('passes debug env when agent debug is enabled', async () => {
    const calls: Array<{ env: NodeJS.ProcessEnv }> = [];

    await runSubagent({
      agent: { ...baseAgent, debug: true },
      task: 'List files',
      cwd: '/repo',
      tempRoot: '/tmp/pi-subagents-test',
      resolvePi: async () => ({ command: '/usr/local/bin/node', entryPoint: '/pi/dist/cli.js' }),
      fs: {
        makeTempDir: async () => '/tmp/pi-subagents-test/run-debug',
        writeFile: async () => undefined,
        removeDir: async () => undefined,
      },
      runner: async (invocation, handlers) => {
        calls.push({ env: invocation.env });
        handlers.stdout(
          JSON.stringify({
            type: 'message_end',
            message: { role: 'assistant', content: [{ type: 'text', text: 'ok' }] },
          }) + '\n',
        );
        return { exitCode: 0 };
      },
    });

    expect(calls[0].env.PI_SUBAGENT_DEBUG).toBe('true');
  });

  test('sends the original body to the child for prompt assembly', async () => {
    const writes: Array<{ filePath: string; content: string }> = [];

    await runSubagent({
      agent: { ...baseAgent, tools: ['read', 'subagent'] },
      task: 'Delegate',
      cwd: '/repo',
      tempRoot: '/tmp/pi-subagents-test',
      availableAgents: ['worker', 'scout'],
      resolvePi: async () => ({ command: '/usr/local/bin/node', entryPoint: '/pi/dist/cli.js' }),
      fs: {
        makeTempDir: async () => '/tmp/pi-subagents-test/run-available',
        writeFile: async (filePath, content) => {
          writes.push({ filePath, content });
        },
        removeDir: async () => undefined,
      },
      runner: async (_invocation, handlers) => {
        handlers.stdout(
          JSON.stringify({
            type: 'message_end',
            message: { role: 'assistant', content: [{ type: 'text', text: 'ok' }] },
          }) + '\n',
        );
        return { exitCode: 0 };
      },
    });

    expect(
      JSON.parse(writes.find((write) => write.filePath.endsWith('agent-profile.json'))!.content),
    ).toMatchObject({ prompt: 'You scout code.' });
  });

  test('filters allowed env by agent allowedAgents', async () => {
    const writes: Array<{ filePath: string; content: string }> = [];

    await runSubagent({
      agent: { ...baseAgent, tools: ['read', 'subagent'], allowedAgents: ['scout'] },
      task: 'Delegate',
      cwd: '/repo',
      tempRoot: '/tmp/pi-subagents-test',
      availableAgents: ['worker', 'scout'],
      resolvePi: async () => ({ command: '/usr/local/bin/node', entryPoint: '/pi/dist/cli.js' }),
      fs: {
        makeTempDir: async () => '/tmp/pi-subagents-test/run-filtered-available',
        writeFile: async (filePath, content) => {
          writes.push({ filePath, content });
        },
        removeDir: async () => undefined,
      },
      runner: async (invocation, handlers) => {
        expect(invocation.env.PI_SUBAGENT_ALLOWED).toBe('scout');
        handlers.stdout(
          JSON.stringify({
            type: 'message_end',
            message: { role: 'assistant', content: [{ type: 'text', text: 'ok' }] },
          }) + '\n',
        );
        return { exitCode: 0 };
      },
    });

    expect(
      JSON.parse(writes.find((write) => write.filePath.endsWith('agent-profile.json'))!.content),
    ).toMatchObject({ prompt: 'You scout code.' });
  });

  test('passes an empty allowed list when no agent is left to delegate to', async () => {
    const allowedFor = async (options: {
      allowedAgents?: string[];
      availableAgents?: string[];
      allowInline?: boolean;
    }) => {
      let env: NodeJS.ProcessEnv = {};
      await runSubagent({
        agent: { ...baseAgent, allowedAgents: options.allowedAgents },
        task: 'Delegate',
        cwd: '/repo',
        availableAgents: options.availableAgents,
        allowInline: options.allowInline,
        resolvePi: async () => ({ command: 'pi', entryPoint: null }),
        fs: {
          makeTempDir: async () => '/tmp/pi-subagents-test/run-empty-allowed',
          writeFile: async () => undefined,
          removeDir: async () => undefined,
        },
        runner: async (invocation, handlers) => {
          env = invocation.env;
          handlers.stdout(
            JSON.stringify({
              type: 'message_end',
              message: { role: 'assistant', content: [{ type: 'text', text: 'ok' }] },
            }) + '\n',
          );
          return { exitCode: 0 };
        },
      });
      if (options.allowInline && !options.allowedAgents) expect(env.PI_SUBAGENT_VISIBLE).toBe('');
      return env.PI_SUBAGENT_ALLOWED;
    };

    const inherited = process.env.PI_SUBAGENT_ALLOWED;
    try {
      // 代理只允许不存在的名字：子进程必须拿到空列表，而不是没有限制。
      delete process.env.PI_SUBAGENT_ALLOWED;
      expect(await allowedFor({ availableAgents: [], allowInline: true })).toBeUndefined();
      expect(
        await allowedFor({ allowedAgents: ['ghost'], availableAgents: ['scout', 'worker'] }),
      ).toBe('');
      // 本进程自身受限时，空列表要覆盖继承来的旧值。
      process.env.PI_SUBAGENT_ALLOWED = 'scout,worker';
      expect(await allowedFor({ allowedAgents: ['ghost'], availableAgents: ['scout'] })).toBe('');
      expect(await allowedFor({ availableAgents: [] })).toBe('');
    } finally {
      if (inherited === undefined) delete process.env.PI_SUBAGENT_ALLOWED;
      else process.env.PI_SUBAGENT_ALLOWED = inherited;
    }
  });

  test('uses append prompt mode, writes long tasks to a temp file, and cleans up', async () => {
    const writes: Array<{ filePath: string; content: string }> = [];
    const removed: string[] = [];
    const calls: Array<{ args: string[] }> = [];
    const longTask = 'x'.repeat(8001);

    const result = await runSubagent({
      agent: {
        ...baseAgent,
        tools: ['read', 'subagent'],
        systemPromptMode: 'append',
        allowedAgents: ['scout', 'researcher'],
      },
      task: longTask,
      cwd: '/repo',
      tempRoot: '/tmp/pi-subagents-test',
      agentDir: '/root/.pi/agent',
      resolvePi: async () => ({ command: '/usr/local/bin/node', entryPoint: '/pi/dist/cli.js' }),
      fs: {
        makeTempDir: async () => '/tmp/pi-subagents-test/run-2',
        writeFile: async (filePath, content) => {
          writes.push({ filePath, content });
        },
        removeDir: async (dir) => {
          removed.push(dir);
        },
      },
      runner: async (invocation, handlers) => {
        calls.push({ args: invocation.args });
        expect(invocation.env.PI_SUBAGENT_ALLOWED).toBe('scout,researcher');
        expect(invocation.env.PI_SUBAGENT_SYSTEM_PROMPT_MODE).toBe('append');
        handlers.stdout(
          JSON.stringify({
            type: 'message_end',
            message: { role: 'assistant', content: [{ type: 'text', text: 'ok' }] },
          }) + '\n',
        );
        return { exitCode: 0 };
      },
    });

    expect(result.output).toBe('ok');
    expect(writes).toEqual([
      {
        filePath: '/tmp/pi-subagents-test/run-2/agent-profile.json',
        content: expect.stringContaining('You scout code.'),
      },
      { filePath: '/tmp/pi-subagents-test/run-2/task.md', content: longTask },
    ]);
    expect(calls[0].args).toContain('-e');
    expect(calls[0].args).not.toContain('--no-context-files');
    expect(calls[0].args).toContain('Task: @/tmp/pi-subagents-test/run-2/task.md');
    expect(removed).toEqual(['/tmp/pi-subagents-test/run-2']);
  });

  test('passes selected skill files to the child Pi', async () => {
    const calls: string[][] = [];

    await runSubagent({
      agent: {
        ...baseAgent,
        skills: ['caveman'],
      },
      task: 'Be brief',
      cwd: path.resolve(__dirname, 'fixtures/skills-project'),
      tempRoot: '/tmp/pi-subagents-test',
      resolvePi: async () => ({ command: '/usr/local/bin/node', entryPoint: '/pi/dist/cli.js' }),
      fs: {
        makeTempDir: async () => '/tmp/pi-subagents-test/run-3',
        writeFile: async () => undefined,
        removeDir: async () => {},
      },
      runner: async (invocation, handlers) => {
        calls.push(invocation.args);
        handlers.stdout(
          JSON.stringify({
            type: 'message_end',
            message: { role: 'assistant', content: [{ type: 'text', text: 'ok' }] },
          }) + '\n',
        );
        return { exitCode: 0 };
      },
    });

    expect(calls[0]).toContain('--skill');
    expect(calls[0]).toContain(
      path.resolve(__dirname, 'fixtures/skills-project/.agents/skills/caveman/SKILL.md'),
    );
  });

  test('attaches missing-skill notices to progress instead of writing to the host terminal', async () => {
    const result = await runSubagent({
      agent: { ...baseAgent, skills: ['__pi_subagents_missing_skill__'] },
      task: 'Be brief',
      cwd: '/repo',
      tempRoot: '/tmp/pi-subagents-test',
      resolvePi: async () => ({ command: '/usr/local/bin/node', entryPoint: '/pi/dist/cli.js' }),
      fs: {
        makeTempDir: async () => '/tmp/pi-subagents-test/run-missing-skill',
        writeFile: async () => undefined,
        removeDir: async () => undefined,
      },
      runner: async (_invocation, handlers) => {
        handlers.stdout(
          JSON.stringify({
            type: 'message_end',
            message: { role: 'assistant', content: [{ type: 'text', text: 'ok' }] },
          }) + '\n',
        );
        return { exitCode: 0 };
      },
    });

    expect(result.warnings).toEqual(['skill not found: __pi_subagents_missing_skill__']);
  });
});
