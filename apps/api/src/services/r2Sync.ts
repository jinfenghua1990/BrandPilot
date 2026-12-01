/**
 * Cloudflare R2 素材拉取（S3 兼容 SigV4，零新增依赖）。
 *
 * 配置优先级：
 *   1) R2_ACCOUNT_ID / R2_BUCKET / R2_ACCESS_KEY_ID / R2_SECRET_ACCESS_KEY
 *   2) R2_ENV_FILE 指向的 .env（例：/Users/gino/Projects/Work-OS/.env）里的 WORKOS_R2_*
 * 拉取后写入 WorkBuddy 批次目录，由现有 syncWorkbuddy() 每 60 秒导入 BrandPilot。
 */
import { createHash, createHmac } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { syncWorkbuddy } from './workbuddy.js';

type R2Config = {
  accountId: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  prefix: string;
  maxObjects: number;
  source: string;
};

type R2Object = { key: string; size: number; etag: string };

type PullResult = {
  status: 'unconfigured' | 'empty' | 'ok' | 'failed';
  message: string;
  prefix?: string;
  brandName?: string;
  objects?: number;
  batchId?: string;
  imported?: any;
};

function loadEnvFile(path: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!path || !existsSync(path)) return out;
  for (const line of readFileSync(path, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!match || match[1].startsWith('#')) continue;
    out[match[1]] = match[2].replace(/^(['"])(.*)\1$/, '$2');
  }
  return out;
}

export function getR2Config(): R2Config | null {
  const fromFile = loadEnvFile(process.env.R2_ENV_FILE || '');
  const pick = (key: string, fallback: string) =>
    (process.env[key] || fromFile[key] || process.env[fallback] || fromFile[fallback] || '').trim();
  const cfg: R2Config = {
    accountId: pick('R2_ACCOUNT_ID', 'WORKOS_R2_ACCOUNT_ID'),
    bucket: pick('R2_BUCKET', 'WORKOS_R2_BUCKET'),
    accessKeyId: pick('R2_ACCESS_KEY_ID', 'WORKOS_R2_ACCESS_KEY_ID'),
    secretAccessKey: pick('R2_SECRET_ACCESS_KEY', 'WORKOS_R2_SECRET_ACCESS_KEY'),
    prefix: (process.env.R2_PREFIX || '').trim().replace(/^\/+|\/+$/g, ''),
    maxObjects: Number(process.env.R2_MAX_OBJECTS || 500),
    source: process.env.R2_ENV_FILE ? `env-file:${process.env.R2_ENV_FILE}` : 'environment',
  };
  if (!cfg.accountId || !cfg.bucket || !cfg.accessKeyId || !cfg.secretAccessKey) return null;
  return cfg;
}

export function r2Configured() {
  return getR2Config() !== null;
}

export function r2Status() {
  const cfg = getR2Config();
  return {
    configured: Boolean(cfg),
    bucket: cfg?.bucket || '',
    prefix: cfg?.prefix || '',
    brandName: process.env.R2_BRAND_NAME || process.env.WORKBUDDY_BRAND_NAME || '卖咖啡的熊',
    maxObjects: cfg?.maxObjects || 500,
    source: cfg?.source || '',
    autoSync: (process.env.R2_AUTO_SYNC || '0') === '1',
    intervalMs: Number(process.env.R2_SYNC_INTERVAL_MS || 3_600_000),
    note: '仅暴露配置状态，不返回任何密钥。',
  };
}

// ---- SigV4（R2 region 固定 auto，path-style 寻址）----
const hmac = (key: string | Buffer, data: string) => createHmac('sha256', key).update(data).digest();
const sha256Hex = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
const enc = (value: string) => encodeURIComponent(value).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
const decodeXml = (value: string) => value
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
  .replace(/&apos;/g, "'").replace(/&amp;/g, '&');

function signedHeaders(cfg: R2Config, path: string, query: Record<string, string> = {}) {
  const host = `${cfg.accountId}.r2.cloudflarestorage.com`;
  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const dateStamp = amzDate.slice(0, 8);
  const canonicalUri = `/${cfg.bucket}${path}`.split('/').map(enc).join('/');
  const canonicalQuery = Object.keys(query).sort()
    .map((key) => `${enc(key)}=${enc(query[key])}`).join('&');
  const payloadHash = sha256Hex('');
  const headers = `host:${host}\nx-amz-content-sha256:${payloadHash}\nx-amz-date:${amzDate}\n`;
  const signed = 'host;x-amz-content-sha256;x-amz-date';
  const canonicalRequest = ['GET', canonicalUri, canonicalQuery, headers, signed, payloadHash].join('\n');
  const scope = `${dateStamp}/auto/s3/aws4_request`;
  const stringToSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256Hex(canonicalRequest)].join('\n');
  const signingKey = hmac(hmac(hmac(hmac(`AWS4${cfg.secretAccessKey}`, dateStamp), 'auto'), 's3'), 'aws4_request');
  const signature = hmac(signingKey, stringToSign).toString('hex');
  const authorization = `AWS4-HMAC-SHA256 Credential=${cfg.accessKeyId}/${scope}, SignedHeaders=${signed}, Signature=${signature}`;
  const url = `https://${host}${canonicalUri}${canonicalQuery ? `?${canonicalQuery}` : ''}`;
  return {
    url,
    headers: { Host: host, 'x-amz-content-sha256': payloadHash, 'x-amz-date': amzDate, Authorization: authorization },
  };
}

async function listObjects(cfg: R2Config): Promise<R2Object[]> {
  const objects: R2Object[] = [];
  let token = '';
  do {
    const query: Record<string, string> = { 'list-type': '2', 'max-keys': String(Math.min(1000, cfg.maxObjects)) };
    if (cfg.prefix) query.prefix = `${cfg.prefix}/`;
    if (token) query['continuation-token'] = token;
    const req = signedHeaders(cfg, '/', query);
    const res = await fetch(req.url, { headers: req.headers, signal: AbortSignal.timeout(20_000) });
    if (!res.ok) throw new Error(`R2 列举失败：HTTP ${res.status}`);
    const xml = await res.text();
    for (const block of xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) {
      const key = decodeXml(block[1].match(/<Key>([\s\S]*?)<\/Key>/)?.[1] || '');
      const etag = decodeXml(block[1].match(/<ETag>([\s\S]*?)<\/ETag>/)?.[1] || '').replace(/^"|"$/g, '');
      const size = Number(block[1].match(/<Size>([\s\S]*?)<\/Size>/)?.[1] || 0);
      if (key) objects.push({ key, size, etag });
      if (objects.length >= cfg.maxObjects) return objects;
    }
    token = decodeXml(xml.match(/<NextContinuationToken>([\s\S]*?)<\/NextContinuationToken>/)?.[1] || '');
  } while (token);
  return objects;
}

async function downloadObject(cfg: R2Config, key: string): Promise<Buffer> {
  const req = signedHeaders(cfg, `/${key.split('/').map(enc).join('/')}`);
  const res = await fetch(req.url, { headers: req.headers, signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw new Error(`R2 下载失败：${key} → HTTP ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

function safeRel(key: string, prefix: string) {
  const raw = prefix && key.startsWith(`${prefix}/`) ? key.slice(prefix.length + 1) : key;
  const rel = raw.replace(/^\/+/, '').split('/').filter((part) => part && part !== '.' && part !== '..').join('/');
  return rel || 'object.bin';
}

const IMAGE_RE = /\.(png|jpe?g|webp|gif|bmp)$/i;

export async function pullR2Assets(options?: { brandName?: string; prefix?: string }): Promise<PullResult> {
  const cfg = getR2Config();
  if (!cfg) return {
    status: 'unconfigured',
    message: '未配置 R2（设置 R2_* 或 R2_ENV_FILE 指向含 WORKOS_R2_* 的 .env）。',
  };
  if (typeof options?.prefix === 'string') cfg.prefix = options.prefix.trim().replace(/^\/+|\/+$/g, '');

  try {
    const all = await listObjects(cfg);
    const images = all.filter((obj) => IMAGE_RE.test(obj.key));
    const manifestObj = all.find((obj) => obj.key.endsWith('manifest.json'));
    if (!images.length && !manifestObj) {
      return { status: 'empty', message: `R2 桶 ${cfg.bucket} 在前缀 ${cfg.prefix || '/'} 下没有图片或 manifest.json。`, prefix: cfg.prefix, objects: 0 };
    }

    // 目标品牌：显式参数 > R2_BRAND_NAME > 从对象键推断 > 默认咖啡品牌
    const keyText = all.map((o) => o.key.toLowerCase()).join(' ');
    const inferred = /alsvid|bike|bicycle|自行车|单车/.test(keyText) ? 'ALSVID'
      : /coffee|咖啡|bear|小熊/.test(keyText) ? '卖咖啡的熊' : '';
    const brandName = options?.brandName || process.env.R2_BRAND_NAME || inferred
      || process.env.WORKBUDDY_BRAND_NAME || '卖咖啡的熊';

    const batchId = `r2-${sha256Hex(cfg.bucket + '|' + cfg.prefix + '|' + brandName + '|' + all.map((o) => `${o.key}:${o.etag}`).join('|')).slice(0, 20)}`;
    const workbuddyRoot = resolve(process.env.WORKBUDDY_CONTENTOS_DIR || '/Users/gino/WorkBuddy/ContentOS');
    const batchDir = join(workbuddyRoot, 'content-library', 'batches', batchId);
    if (existsSync(join(batchDir, 'manifest.json')) && existsSync(join(batchDir, '.ready'))) {
      return { status: 'ok', message: 'R2 内容未变化，批次已存在。', prefix: cfg.prefix, objects: all.length, batchId };
    }
    await mkdir(batchDir, { recursive: true });

    let manifest: any = null;
    if (manifestObj) {
      try {
        manifest = JSON.parse((await downloadObject(cfg, manifestObj.key)).toString('utf8'));
      } catch (error) {
        return { status: 'failed', message: `R2 manifest.json 解析失败：${(error as Error).message}` };
      }
    }

    const downloaded = new Map<string, string>();
    const targets = manifestObj && manifest ? all : images;
    for (const obj of targets) {
      const rel = safeRel(obj.key, cfg.prefix);
      const target = join(batchDir, rel);
      await mkdir(join(target, '..'), { recursive: true });
      await writeFile(target, await downloadObject(cfg, obj.key));
      downloaded.set(rel, target);
    }

    if (manifest && Array.isArray(manifest.items)) {
      manifest.batch_id = batchId;
      manifest.brand_name = options?.brandName || manifest.brand_name || brandName;
      manifest.schema_version = manifest.schema_version || 'contentos.workbuddy/v1';
    } else {
      manifest = {
        schema_version: 'contentos.workbuddy/v1',
        batch_id: batchId,
        brand_name: brandName,
        topic: 'R2 对象库素材',
        items: images.map((obj, index) => {
          const rel = safeRel(obj.key, cfg.prefix);
          const name = rel.split('/').pop() || rel;
          return {
            id: `r2-${index + 1}-${sha256Hex(obj.key).slice(0, 8)}`,
            title: name.replace(/\.[^.]+$/, ''),
            body: `来自 R2 对象库素材：${rel}`,
            image_prompt: '',
            images: [rel],
          };
        }),
      };
    }

    await writeFile(join(batchDir, 'manifest.json'), JSON.stringify(manifest, null, 2));
    await writeFile(join(batchDir, '.ready'), '');
    const imported = await syncWorkbuddy();
    return {
      status: 'ok',
      message: `已从 R2 拉取 ${all.length} 个对象（品牌：${brandName}），批次 ${batchId} 已交由 syncWorkbuddy 导入。`,
      prefix: cfg.prefix,
      brandName,
      objects: all.length,
      batchId,
      imported,
    };
  } catch (error) {
    return { status: 'failed', message: (error as Error).message || 'R2 拉取失败' };
  }
}
