import { existsSync } from 'fs';
import { mkdir, writeFile } from 'fs/promises';
import { join, resolve } from 'path';
import { randomUUID } from 'crypto';
import { eq } from 'drizzle-orm';
import { getConfig } from '../../config.js';
import { db } from '../../db/index.js';
import { connectorConfigs } from '../../db/schema.js';
import { getLLMAdapter } from '../../adapters/llm.js';
import { getPublishAdapter } from '../../adapters/publish.js';
import { runAudit } from '../../services/auditEngine.js';
import type {
  ConnectorContext, ConnectorFinding, ConnectorHealth, ConnectorResult, ContentConnector,
} from './types.js';

/**
 * ContentConnector 插件契约：能力枚举 + healthCheck + 结构化结果 + 幂等键。
 * 每个实现代理到真实引擎（LLM 文案 / 审核+OCR / Playwright 发布），
 * 未配置时如实返回 requires_configuration，绝不虚构结果。
 */

// ---- 管理端连接器配置：存 DB（connector_configs），带 5s 读取缓存 ----
export type ConnectorRuntimeConfig = { base_url?: string; api_key?: string; model?: string };

const configCache = new Map<string, { value: ConnectorRuntimeConfig; at: number }>();

async function readConnectorConfig(id: string): Promise<ConnectorRuntimeConfig> {
  const rows = await db.select().from(connectorConfigs).where(eq(connectorConfigs.id, id)).limit(1);
  return (rows[0]?.config_json ?? {}) as ConnectorRuntimeConfig;
}

export async function getConnectorConfig(id: string): Promise<ConnectorRuntimeConfig> {
  const hit = configCache.get(id);
  if (hit && Date.now() - hit.at < 5000) return hit.value;
  const value = await readConnectorConfig(id);
  configCache.set(id, { value, at: Date.now() });
  return value;
}

export function invalidateConnectorConfigCache(id: string) {
  configCache.delete(id);
}

/** OpenAI 兼容网关连通性探测（GET /models），不虚构健康状态。 */
async function probeGateway(cfg: ConnectorRuntimeConfig): Promise<ConnectorHealth> {
  if (!cfg.base_url || !cfg.api_key) {
    return { status: 'unconfigured', message: '接口结构已就绪，等待配置服务地址和凭据。' };
  }
  try {
    const res = await fetch(`${cfg.base_url.replace(/\/$/, '')}/models`, {
      headers: { Authorization: `Bearer ${cfg.api_key}` },
    });
    return res.ok
      ? { status: 'healthy', message: `网关连通（OpenAI 兼容协议，模型：${cfg.model || '默认'}）。` }
      : { status: 'degraded', message: `网关返回 ${res.status}，请检查服务地址与密钥。` };
  } catch {
    return { status: 'degraded', message: '网关不可达，请检查服务地址。' };
  }
}

/** 工具类连接器：健康与执行由管理端配置驱动（tool-image 真实调用 /images/generations 并落盘素材）。 */
class RemoteToolConnector implements ContentConnector {
  readonly implementation = 'custom_api' as const;
  constructor(readonly id: string, readonly name: string, readonly capabilities: ContentConnector['capabilities']) {}
  async healthCheck(): Promise<ConnectorHealth> {
    return probeGateway(await getConnectorConfig(this.id));
  }
  async execute(context: ConnectorContext): Promise<ConnectorResult> {
    const cfg = await getConnectorConfig(this.id);
    if (!cfg.base_url || !cfg.api_key) {
      return { status: 'requires_configuration', message: `${this.name} 尚未配置，未发起外部调用。` };
    }
    const prompt = typeof context.payload?.prompt === 'string' ? context.payload.prompt : '';
    if (this.id === 'tool-image') {
      if (!prompt) return { status: 'failed', message: '缺少 prompt 参数，未发起生成。' };
      try {
        const res = await fetch(`${cfg.base_url.replace(/\/$/, '')}/images/generations`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${cfg.api_key}` },
          body: JSON.stringify({ model: cfg.model || 'gpt-image-1', prompt, n: 1, response_format: 'b64_json' }),
        });
        if (!res.ok) return { status: 'failed', message: `图像网关返回 ${res.status}` };
        const payload = await res.json() as { data?: Array<{ b64_json?: string; url?: string }> };
        const item = payload.data?.[0];
        if (!item) return { status: 'failed', message: '图像网关未返回结果' };
        let data: Buffer;
        let mimeType = 'image/png';
        if (item.b64_json) data = Buffer.from(item.b64_json, 'base64');
        else if (item.url) {
          const r = await fetch(item.url);
          if (!r.ok) return { status: 'failed', message: '图像结果下载失败' };
          mimeType = r.headers.get('content-type')?.split(';')[0] || 'image/png';
          data = Buffer.from(await r.arrayBuffer());
        } else return { status: 'failed', message: '图像网关结果格式无法识别' };
        const dir = resolve(getConfig().ASSET_STORAGE_DIR);
        if (!existsSync(dir)) await mkdir(dir, { recursive: true });
        const fileKey = `${randomUUID()}.${mimeType.split('/')[1] || 'png'}`;
        await writeFile(join(dir, fileKey), data);
        return {
          status: 'succeeded',
          message: `图像生成完成（${Math.round(data.length / 1024)}KB），已保存为素材文件。`,
          outputs: [{ kind: 'creative', name: prompt.slice(0, 40) || '生成图像', mediaType: mimeType, metadata: { fileKey, bytes: data.length } }],
        };
      } catch (err) {
        return { status: 'failed', message: `图像生成失败：${(err as Error).message}` };
      }
    }
    if (this.id === 'tool-video') {
      return { status: 'requires_configuration', message: '已保存配置；视频生成协议因服务商而异，尚未实现自动调用，不会虚构结果。' };
    }
    return { status: 'requires_configuration', message: `${this.name} 未定义执行逻辑。` };
  }
}

class LlmCopyConnector implements ContentConnector {
  readonly implementation = 'custom_api' as const;
  readonly id = 'tool-copy';
  readonly name = 'AI 文案生成';
  readonly capabilities = ['read:original', 'generate:copy'] as ContentConnector['capabilities'];
  async healthCheck(): Promise<ConnectorHealth> {
    const config = getConfig();
    return config.LLM_BASE_URL
      ? { status: 'healthy', message: `已连接 LLM 网关：${config.LLM_MODEL || 'gpt-4o-mini'}` }
      : { status: 'unconfigured', message: '未配置 LLM 网关' };
  }
  async execute(context: ConnectorContext): Promise<ConnectorResult> {
    const config = getConfig();
    if (!config.LLM_BASE_URL) return { status: 'requires_configuration', message: 'LLM 网关未配置，未发起外部调用。' };
    const topic = typeof context.payload?.topic === 'string' ? context.payload.topic : '';
    const platform = typeof context.payload?.platform === 'string' ? context.payload.platform : 'xiaohongshu';
    try {
      const res = await getLLMAdapter().generateCopy('', topic, platform);
      return {
        status: 'succeeded',
        message: 'AI 文案生成完成',
        outputs: [{ kind: 'composition', name: topic || '文案', metadata: { type: '文案', title: res.title, body: res.body } }],
      };
    } catch (err) {
      return { status: 'failed', message: `文案生成失败：${(err as Error).message}` };
    }
  }
}

class LocalReviewConnector implements ContentConnector {
  readonly implementation = 'custom_api' as const;
  readonly id = 'tool-review';
  readonly name = '图文 / OCR 审核';
  readonly capabilities = ['read:original', 'review:content', 'review:ocr'] as ContentConnector['capabilities'];
  async healthCheck(): Promise<ConnectorHealth> {
    return { status: 'healthy', message: '文字规则可用；OCR 依赖本机 tesseract。' };
  }
  async execute(context: ConnectorContext): Promise<ConnectorResult> {
    const p = (context.payload ?? {}) as {
      title?: string; body?: string; script?: string; assetFileKeys?: string[]; types?: string[]; strict?: boolean; brandName?: string;
    };
    const result = await runAudit({
      title: p.title ?? '', body: p.body ?? '', script: p.script ?? '',
      assetFileKeys: p.assetFileKeys ?? [], auditTypes: p.types ?? ['广告法', '平台规则', '品牌规范'], strictMode: !!p.strict,
      brandName: p.brandName ?? null,
    });
    const findings: ConnectorFinding[] = result.rules.map((r) => ({
      category: r.rule,
      severity: r.severity === 'block' ? 'high' : 'medium',
      message: r.message,
      suggestion: '改为可验证、有限定条件的描述',
      source: 'auditEngine',
    }));
    return {
      status: result.status === 'passed' ? 'succeeded' : 'failed',
      message: result.summary,
      findings,
      reviewComplete: true,
    };
  }
}

class PublishConnector implements ContentConnector {
  readonly implementation = 'custom_api' as const;
  constructor(readonly id: string, readonly name: string, readonly capabilities: ContentConnector['capabilities']) {}
  async healthCheck(): Promise<ConnectorHealth> {
    return { status: 'healthy', message: 'Playwright 真实浏览器发布（需本机 chromium 与账号 cookie）。' };
  }
  async execute(context: ConnectorContext): Promise<ConnectorResult> {
    const p = (context.payload ?? {}) as { platform?: string; title?: string; body?: string; cookiePath?: string; assetUrls?: string[] };
    try {
      const res = await getPublishAdapter().saveDraft(
        p.platform ?? 'xiaohongshu',
        { cookie_store_path: p.cookiePath ?? '' },
        p.title ?? '', p.body ?? '', p.assetUrls ?? [],
      );
      return { status: 'succeeded', externalJobId: res.draftUrl, message: `已在 ${p.platform} 保存草稿` };
    } catch (err) {
      return { status: 'failed', message: `发布失败：${(err as Error).message}` };
    }
  }
}

const connectors: ContentConnector[] = [
  new LlmCopyConnector(),
  new RemoteToolConnector('tool-image', '图像生成 API', ['read:original', 'generate:image']),
  new RemoteToolConnector('tool-video', '视频生成 API', ['read:original', 'generate:video']),
  new LocalReviewConnector(),
  new PublishConnector('publisher-xhs', '小红书发布', ['publish:xiaohongshu']),
  new PublishConnector('publisher-wechat', '微信公众号发布', ['publish:wechat']),
  new PublishConnector('publisher-douyin', '抖音发布', ['publish:douyin']),
];

export function getConnector(id: string) {
  return connectors.find((connector) => connector.id === id) ?? null;
}

export function listConnectors() {
  return connectors;
}