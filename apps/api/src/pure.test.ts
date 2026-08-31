import { describe, expect, it } from 'vitest';
import { extractLLMJson } from '@brandpilot/adapters';
import { computePublishDelayMs } from './routes/publish.js';

describe('extractLLMJson（多协议 LLM 返回解析）', () => {
  it('解析纯 JSON 文本', () => {
    const r = extractLLMJson('{"title":"T","body":"B","image_prompt":"P"}');
    expect(r?.title).toBe('T');
    expect(r?.body).toBe('B');
    expect(r?.image_prompt).toBe('P');
  });

  it('容忍 Markdown 代码围栏与前缀文案', () => {
    const r = extractLLMJson('好的，以下是结果：\n```json\n{"title":"A","body":"B"}\n```');
    expect(r?.title).toBe('A');
  });

  it('无 JSON 时返回 null 而不是抛错', () => {
    expect(extractLLMJson('抱歉，无法生成')).toBeNull();
  });

  it('畸形 JSON 返回 null', () => {
    expect(extractLLMJson('{"title": ')).toBeNull();
  });
});

describe('computePublishDelayMs（定时发布排期）', () => {
  const now = Date.parse('2026-08-28T12:00:00Z');

  it('未来时间返回正延迟毫秒', () => {
    const d = computePublishDelayMs('2026-08-28T12:05:00Z', now);
    expect(d).toBe(5 * 60_000);
  });

  it('过去/当前时间返回 null（立即执行）', () => {
    expect(computePublishDelayMs('2026-08-28T11:59:00Z', now)).toBeNull();
    expect(computePublishDelayMs('2026-08-28T12:00:00Z', now)).toBeNull();
  });

  it('非法时间抛错', () => {
    expect(() => computePublishDelayMs('not-a-time', now)).toThrow();
  });
});
