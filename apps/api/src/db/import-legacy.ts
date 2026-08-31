import { execFileSync } from 'node:child_process';
import { copyFile, mkdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { eq } from 'drizzle-orm';
import { db } from './index.js';
import { assets, auditLogs, brands, contentItems } from './schema.js';
import { getConfig } from '../config.js';

const legacyDatabasePath = process.env.LEGACY_DB_PATH ?? '/Users/gino/Library/Application Support/ContentOS/data/contentos.db';
const legacyAssetDirectory = process.env.LEGACY_ASSET_DIR ?? '/Users/gino/Library/Application Support/ContentOS/data/assets';
const assetDirectory = resolve(getConfig().ASSET_STORAGE_DIR);

const pythonReader = String.raw`
import json, sqlite3, sys
db = sqlite3.connect(sys.argv[1])
db.row_factory = sqlite3.Row
contents = [dict(row) for row in db.execute('select id,title,body,status,updated_at,generated_at,image_prompt from contents order by id')]
assets = [dict(row) for row in db.execute('select id,content_id,filename,storage_key,mime_type,size,category,material_kind,trashed,trashed_at,created_at from assets order by id')]
print(json.dumps({'contents': contents, 'assets': assets}, ensure_ascii=False))
`;

type LegacyContent = {
  id: number;
  title: string;
  body: string;
  status: string;
  updated_at: string | null;
  generated_at: string | null;
  image_prompt: string | null;
};

type LegacyAsset = {
  id: number;
  content_id: number | null;
  filename: string;
  storage_key: string;
  mime_type: string;
  size: number;
  category: string;
  material_kind: string;
  trashed: number;
  trashed_at: string | null;
  created_at: string | null;
};

function legacyUuid(namespace: string, id: number): string {
  const hex = createHash('sha256').update(`${namespace}:${id}`).digest('hex').slice(0, 32).split('');
  hex[12] = '5';
  hex[16] = ((Number.parseInt(hex[16], 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8).join('')}-${hex.slice(8, 12).join('')}-${hex.slice(12, 16).join('')}-${hex.slice(16, 20).join('')}-${hex.slice(20).join('')}`;
}

function asDate(value: string | null): Date {
  if (!value) return new Date();
  const normalized = /(?:Z|[+-]\d\d:\d\d)$/.test(value) ? value : `${value}Z`;
  const result = new Date(normalized);
  return Number.isNaN(result.getTime()) ? new Date() : result;
}

function contentStatus(status: string): 'draft' | 'review' | 'approved' | 'published' | 'failed' {
  switch (status) {
    case 'REVIEW': return 'review';
    case 'APPROVED': return 'approved';
    case 'PUBLISHED': return 'published';
    case 'FAILED': return 'failed';
    default: return 'draft';
  }
}

function assetOrigin(materialKind: string): 'USER_ORIGINAL' | 'HISTORICAL_ARCHIVE' | 'NEEDS_REVIEW' {
  if (materialKind === 'material') return 'USER_ORIGINAL';
  if (materialKind === 'archive') return 'HISTORICAL_ARCHIVE';
  return 'NEEDS_REVIEW';
}

async function main(): Promise<void> {
  const raw = execFileSync('/usr/bin/python3', ['-c', pythonReader, legacyDatabasePath], { encoding: 'utf8' });
  const source = JSON.parse(raw) as { contents: LegacyContent[]; assets: LegacyAsset[] };
  await mkdir(assetDirectory, { recursive: true });

  const existingBrands = await db.select().from(brands).where(eq(brands.name, '卖咖啡的熊')).limit(1);
  const brand = existingBrands[0] ?? (await db.insert(brands).values({
    name: '卖咖啡的熊', industry: '食品饮料', strategy: '真实、克制、生活化', tone: '温暖、专业',
  }).returning())[0];

  const contentIds = new Map<number, string>();
  for (const item of source.contents) {
    const id = legacyUuid('legacy-content', item.id);
    contentIds.set(item.id, id);
    const existing = await db.select({ id: contentItems.id }).from(contentItems).where(eq(contentItems.id, id)).limit(1);
    const values = {
      brand_id: brand.id,
      title: item.title,
      body: item.body,
      platforms: ['xiaohongshu', 'wechat_public', 'douyin'],
      status: contentStatus(item.status),
      script: '',
      asset_ids: [] as string[],
      generation_id: null,
      error: '',
      created_at: asDate(item.generated_at ?? item.updated_at),
      updated_at: asDate(item.updated_at ?? item.generated_at),
    };
    if (existing.length) {
      await db.update(contentItems).set(values).where(eq(contentItems.id, id));
    } else {
      await db.insert(contentItems).values({ id, ...values });
      await db.insert(auditLogs).values({ action: 'CREATE', entity: 'content', entity_id: id, detail: `迁移旧 Content OS 内容：${item.title}` });
    }
  }

  const assetIdsByContent = new Map<number, string[]>();
  let copied = 0;
  for (const item of source.assets) {
    const id = legacyUuid('legacy-asset', item.id);
    const sourceFile = join(legacyAssetDirectory, item.storage_key);
    const targetFile = join(assetDirectory, item.storage_key);
    try {
      await copyFile(sourceFile, targetFile, 0);
      copied += 1;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
    }

    const linkedContentId = item.content_id ? contentIds.get(item.content_id) ?? null : null;
    if (linkedContentId && item.content_id) {
      const list = assetIdsByContent.get(item.content_id) ?? [];
      list.push(id);
      assetIdsByContent.set(item.content_id, list);
    }
    const existing = await db.select({ id: assets.id }).from(assets).where(eq(assets.id, id)).limit(1);
    const values = {
      brand_id: brand.id,
      name: item.filename || item.storage_key,
      mime_type: item.mime_type || 'application/octet-stream',
      file_key: item.storage_key,
      file_size_bytes: item.size || 0,
      origin: assetOrigin(item.material_kind),
      category: item.category || '',
      is_trashed: Boolean(item.trashed),
      trashed_at: item.trashed_at ? asDate(item.trashed_at) : null,
      created_at: asDate(item.created_at),
      updated_at: asDate(item.created_at),
    };
    if (existing.length) {
      await db.update(assets).set(values).where(eq(assets.id, id));
    } else {
      await db.insert(assets).values({ id, ...values });
      await db.insert(auditLogs).values({ action: 'CREATE', entity: 'asset', entity_id: id, detail: `迁移旧 Content OS 素材：${item.filename || item.storage_key}` });
    }
  }

  for (const item of source.contents) {
    const id = contentIds.get(item.id);
    if (!id) continue;
    await db.update(contentItems).set({ asset_ids: assetIdsByContent.get(item.id) ?? [] }).where(eq(contentItems.id, id));
  }

  console.log(JSON.stringify({ brandId: brand.id, contents: source.contents.length, assets: source.assets.length, copied }));
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
