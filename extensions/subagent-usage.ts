import type { Usage } from '@earendil-works/pi-ai';

export interface SubagentUsageRecord {
  kind: 'subagent';
  provider: string;
  model: string;
  usage: Usage;
  note: string;
}

function amount(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;
}

function name(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined;
}

// JSON 流也可能来自旧版 pi。保留用量细分，补齐会话统计直接相加的必填项。
function recordFrom(value: unknown, note: string): SubagentUsageRecord | undefined {
  if (!value || typeof value !== 'object') return;
  const item = value as Record<string, unknown>;
  const provider = name(item.provider);
  const model = name(item.responseModel) ?? name(item.model);
  if (!provider || !model || !item.usage || typeof item.usage !== 'object') return;
  const raw = item.usage as Partial<Usage>;
  const input = amount(raw.input);
  const output = amount(raw.output);
  const cacheRead = amount(raw.cacheRead);
  const cacheWrite = amount(raw.cacheWrite);
  const totalTokens = amount(raw.totalTokens) || input + output + cacheRead + cacheWrite;
  const cost = {
    input: amount(raw.cost?.input),
    output: amount(raw.cost?.output),
    cacheRead: amount(raw.cost?.cacheRead),
    cacheWrite: amount(raw.cost?.cacheWrite),
    total: amount(raw.cost?.total),
    ...(raw.cost?.totalFromProvider !== undefined && {
      totalFromProvider: raw.cost.totalFromProvider,
    }),
  };
  if (!totalTokens && !cost.total) return;
  return {
    kind: 'subagent',
    provider,
    model,
    note,
    usage: { ...raw, input, output, cacheRead, cacheWrite, totalTokens, cost },
  };
}

export function createUsageReporter(
  agent: string,
  append: (record: SubagentUsageRecord) => void,
  toolCallId?: string,
) {
  let note = toolCallId ? `${agent} call:${toolCallId}` : agent;
  const nestedEntries = new Set<string>();
  // agent_end 重放本轮消息。按出现次数匹配，两个用量完全相同的请求也应各计一次。
  const reported = new Map<string, number>();
  return (event: Record<string, unknown>) => {
    if (event.type === 'session' && name(event.id)) note = `${agent} session:${event.id}`;
    if (event.type === 'agent_start') reported.clear();
    if (event.type === 'entry_appended') {
      // 递归委派的用量由子进程单独写入，不属于它自己的 assistant 消息。
      const entry = event.entry as Record<string, unknown> | undefined;
      if (entry?.type !== 'usage' || entry.kind !== 'subagent') return;
      const id = name(entry.id);
      if (id && nestedEntries.has(id)) return;
      const record = recordFrom(entry, name(entry.note) ?? note);
      if (!record) return;
      if (id) nestedEntries.add(id);
      append(record);
      return;
    }
    const summary = event.type === 'agent_end';
    if (!summary && event.type !== 'message_end') return;
    const messages = summary ? event.messages : [event.message];
    if (!Array.isArray(messages)) return;
    const seen = summary ? new Map<string, number>() : reported;
    for (const message of messages) {
      if (message?.role !== 'assistant') continue;
      const record = recordFrom(message, note);
      if (!record) continue;
      const key = JSON.stringify([message.timestamp, record.provider, record.model]);
      const count = (seen.get(key) ?? 0) + 1;
      seen.set(key, count);
      if (summary && count <= (reported.get(key) ?? 0)) continue;
      reported.set(key, count);
      append(record);
    }
  };
}
