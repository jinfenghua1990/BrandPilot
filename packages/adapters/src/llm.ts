import { getConfig } from '@brandpilot/config';

export interface LLMResult { title: string; body: string; image_prompt: string; raw: string; }
export interface LLMAdapter { generateCopy(brand: string, topic: string, platform: string): Promise<LLMResult>; }

type Protocol = 'openai-compatible' | 'airobot-workspace' | 'anthropic-messages' | 'gemini-generate-content' | 'ollama';

const SYSTEM_PROMPT = '你是品牌内容编辑。输出简洁、真实、可审核的内容。';

function userPrompt(brand: string, topic: string, platform: string): string {
  return `品牌：${brand}\n平台：${platform}\n主题：${topic}\n请输出 JSON，字段为 title、body、image_prompt。不要输出 Markdown 代码围栏。`;
}

/** 从 LLM 返回文本中提取 JSON 对象（容忍 Markdown 围栏与前后缀文案）。 */
export function extractLLMJson(content: string): { title?: string; body?: string; image_prompt?: string } | null {
  const match = content.match(/\{[\s\S]*\}/);
  if (!match) return null;
  try { return JSON.parse(match[0]); } catch { return null; }
}

async function requestJson(url: string, init: RequestInit): Promise<any> {
  let response: Response;
  try {
    response = await fetch(url, { ...init, signal: AbortSignal.timeout(30_000) });
  } catch {
    throw new Error('无法连接 LLM 网关，请检查地址、网络与网关可用性');
  }
  if (!response.ok) throw new Error(`LLM 网关返回 ${response.status}：${(await response.text()).slice(0, 200)}`);
  try { return await response.json(); } catch { throw new Error('LLM 网关返回了非 JSON 响应'); }
}

/** 各协议响应中提取纯文本。 */
function asText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    return value.map((part) => (typeof part === 'object' && part !== null && 'text' in part ? String((part as any).text) : '')).join('');
  }
  return '';
}

/**
 * 多协议 LLM 网关适配器（自 5174 Content Studio Next 迁移）：
 * openai-compatible / anthropic-messages / gemini-generate-content / ollama / airobot-workspace。
 * 由 LLM_PROTOCOL 配置切换，默认 openai-compatible，未配置协议密钥时如实报错。
 */
export class MultiProtocolLLMAdapter implements LLMAdapter {
  async generateCopy(brand: string, topic: string, platform: string): Promise<LLMResult> {
    const config = getConfig();
    const protocol = (config.LLM_PROTOCOL || 'openai-compatible') as Protocol;
    if (!config.LLM_BASE_URL) throw new Error('LLM_BASE_URL 未配置，未发起外部调用');
    if (!config.LLM_API_KEY && protocol !== 'ollama' && protocol !== 'airobot-workspace') {
      throw new Error(`协议 ${protocol} 需要 LLM_API_KEY`);
    }
    const content = await this.dispatch(protocol, brand, topic, platform);
    const parsed = extractLLMJson(content);
    const title = parsed?.title || '';
    let body = parsed?.body || '';
    if (!body) body = content;
    return { title, body, image_prompt: parsed?.image_prompt || '', raw: content };
  }

  private async dispatch(protocol: Protocol, brand: string, topic: string, platform: string): Promise<string> {
    const config = getConfig();
    const base = config.LLM_BASE_URL.replace(/\/+$/, '');
    const messages = [
      { role: 'system', content: SYSTEM_PROMPT },
      { role: 'user', content: userPrompt(brand, topic, platform) },
    ];
    switch (protocol) {
      case 'openai-compatible': {
        const data = await requestJson(`${base}/chat/completions`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.LLM_API_KEY}` },
          body: JSON.stringify({ model: config.LLM_MODEL, temperature: 0.7, messages }),
        });
        return String(data?.choices?.[0]?.message?.content || '');
      }
      case 'airobot-workspace': {
        const data = await requestJson(`${base}/api/research-workspace/chat`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(config.LLM_API_KEY ? { Authorization: `Bearer ${config.LLM_API_KEY}` } : {}),
          },
          body: JSON.stringify({ messages, context: { source: 'brandpilot', output: 'content_json' } }),
        });
        return asText(data?.data?.content ?? data?.data?.message ?? data?.content ?? data?.message);
      }
      case 'anthropic-messages': {
        const data = await requestJson(`${base}/v1/messages`, {
          method: 'POST',
          headers: { 'x-api-key': config.LLM_API_KEY, 'anthropic-version': '2023-06-01', 'Content-Type': 'application/json' },
          body: JSON.stringify({ model: config.LLM_MODEL, max_tokens: 1800, system: SYSTEM_PROMPT, messages: [{ role: 'user', content: userPrompt(brand, topic, platform) }] }),
        });
        return asText(data?.content);
      }
      case 'gemini-generate-content': {
        const model = encodeURIComponent(config.LLM_MODEL || 'gemini-2.0-flash');
        const data = await requestJson(`${base}/models/${model}:generateContent`, {
          method: 'POST',
          headers: { 'x-goog-api-key': config.LLM_API_KEY, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
            contents: [{ role: 'user', parts: [{ text: userPrompt(brand, topic, platform) }] }],
            generationConfig: { responseMimeType: 'application/json' },
          }),
        });
        return asText(data?.candidates?.[0]?.content?.parts);
      }
      case 'ollama': {
        const data = await requestJson(`${base}/api/chat`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ model: config.LLM_MODEL, stream: false, messages }),
        });
        return String(data?.message?.content || '');
      }
    }
  }
}

let _llm: LLMAdapter | null = null;
export function getLLMAdapter(): LLMAdapter {
  if (!_llm) _llm = new MultiProtocolLLMAdapter();
  return _llm;
}
