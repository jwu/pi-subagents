import { describe, expect, test } from 'bun:test';
import type { AgentConfig } from '../extensions/agent-loader.ts';
import { runSubagent } from '../extensions/subagent-executor.ts';
import { registerSubagentTool } from '../extensions/subagent-tool.ts';
import type { SubagentUsageRecord } from '../extensions/subagent-usage.ts';

const agent: AgentConfig = {
  name: 'scout',
  tools: [],
  thinking: 'off',
  systemPromptMode: 'replace',
  maxDepth: 3,
  debug: false,
  prompt: 'Scout.',
  source: 'global',
  filePath: '/agents/scout.md',
};
const usage = {
  input: 10,
  output: 4,
  reasoning: 2,
  cacheRead: 3,
  cacheWrite: 1,
  cacheWrite1h: 1,
  totalTokens: 18,
  cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0, total: 4, totalFromProvider: true },
};
const message = {
  role: 'assistant',
  provider: 'p',
  model: 'group/default',
  responseModel: 'actual',
  usage,
  content: [{ type: 'text', text: 'done' }],
};
const end = { type: 'message_end', message };

async function execute(
  events: unknown[],
  options: {
    legacy?: boolean;
    fail?: boolean;
    append?: (record: SubagentUsageRecord) => void;
    getSessionId?: () => string;
  } = {},
) {
  const records: SubagentUsageRecord[] = [];
  let tool: any;
  registerSubagentTool(
    {
      registerTool: (definition) => {
        tool = definition;
      },
      appendUsage: options.legacy
        ? undefined
        : (options.append ?? ((record) => records.push(record))),
    },
    {
      agents: [agent],
      env: {},
      run: (params) =>
        runSubagent({
          ...params,
          fs: {
            makeTempDir: async () => '/tmp/pi-subagents-test/usage',
            writeFile: async () => undefined,
            removeDir: async () => undefined,
          },
          runner: async (_, handlers) => {
            for (const event of events) handlers.stdout(JSON.stringify(event) + '\n');
            if (options.fail) throw new Error('child failed');
            return { exitCode: 0 };
          },
        }),
    },
  );
  const result = await tool.execute(
    'call-1',
    { agent: 'scout', task: 'Scout' },
    undefined,
    undefined,
    {
      cwd: '/repo',
      sessionManager: { getSessionId: options.getSessionId ?? (() => 'parent') },
    },
  );
  return { records, result };
}

describe('subagent usage accounting', () => {
  test('matches summary replays by occurrence, retaining real model, cost and token breakdowns', async () => {
    const other = {
      role: 'assistant',
      provider: 'q',
      model: 'other',
      usage: { input: 5, output: 3 },
    };
    const summary = { type: 'agent_end', messages: [message, message, other] };
    const { records } = await execute([
      { type: 'session', id: 'child' },
      { type: 'message_update', message },
      end,
      end,
      summary,
      summary,
    ]);
    const first = {
      kind: 'subagent',
      provider: 'p',
      model: 'actual',
      note: 'scout session:child',
      usage,
    };
    expect(records).toEqual([
      first,
      first,
      {
        ...first,
        provider: 'q',
        model: 'other',
        usage: {
          input: 5,
          output: 3,
          totalTokens: 8,
          cacheRead: 0,
          cacheWrite: 0,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
      },
    ]);
  });

  test('keeps completed usage on failure, skipping empty, unattributed and non-assistant messages', async () => {
    const { records, result } = await execute(
      [
        end,
        { ...end, message: { ...message, usage: {} } },
        { ...end, message: { ...message, provider: '' } },
        { ...end, message: { ...message, role: 'toolResult' } },
      ],
      { fail: true },
    );
    expect(result.isError).toBe(true);
    expect(records).toHaveLength(1);
    expect(records[0].note).toBe('scout call:call-1');
  });

  test('forwards nested usage once and ignores tool snapshots and other entry kinds', async () => {
    const entry = {
      type: 'usage',
      id: 'u1',
      kind: 'subagent',
      note: 'worker session:nested',
      provider: 'p',
      model: 'worker',
      usage,
    };
    const nested = { type: 'entry_appended', entry };
    const { records } = await execute([
      nested,
      nested,
      { ...nested, entry: { ...entry, id: 'u2', kind: 'cache_warm' } },
      { type: 'tool_execution_update', partialResult: { details: entry } },
    ]);
    expect(records).toEqual([
      { kind: 'subagent', provider: 'p', model: 'worker', note: entry.note, usage },
    ]);
  });

  test('skips stale writes and tolerates disposed contexts, failed writes and legacy pi', async () => {
    let reads = 0;
    const switched = await execute([end, end], {
      getSessionId: () => (++reads < 3 ? 'parent' : 'new'),
    });
    expect(switched.records).toHaveLength(1);
    const disposed = () => {
      throw new Error('disposed');
    };
    let active = true;
    for (const options of [
      { legacy: true },
      { getSessionId: disposed },
      { append: disposed },
      {
        getSessionId: () => {
          if (!active) return disposed();
          active = false;
          return 'parent';
        },
      },
    ]) {
      const { result, records } = await execute([end], options);
      expect(result.isError).toBe(false);
      expect(result.details.usage.input).toBe(10);
      expect(records).toEqual([]);
    }
  });
});
