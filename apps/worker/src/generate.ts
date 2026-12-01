import { Worker } from 'bullmq';
import { and, eq, inArray } from 'drizzle-orm';
import { mkdir, readFile, writeFile } from 'fs/promises';
import { existsSync } from 'fs';
import { join } from 'path';
import { randomUUID } from 'crypto';
import { db, contentItems, generationTasks, assets } from './db.js';
import { getImageAdapter } from '@brandpilot/adapters';
import { redisConnection as connection, assetDir } from './env.js';

const MAX_REFERENCE_BYTES = 10 * 1024 * 1024;

interface GenerateJobData {
  contentId: string; brandId: string; brandName: string;
  topic: string; platform: string; assetIds: string[];
  includeImage: boolean; includeScript: boolean;
}

type ReferenceAsset = { name: string; category: string; mime_type: string; file_key: string };

function parseLLMContent(content: unknown): { title: string; body: string; image_prompt: string } {
  const text = typeof content === 'string' ? content : JSON.stringify(content ?? '');
  try {
    const jsonMatch = text.match(/\{[\s\S]*\}/);
    if (jsonMatch) {
      const parsed = JSON.parse(jsonMatch[0]);
      return { title: parsed.title || '', body: parsed.body || text, image_prompt: parsed.image_prompt || '' };
    }
  } catch { /* fall back to plain text */ }
  return { title: '', body: text, image_prompt: '' };
}

async function callLLM(brand: string, topic: string, platform: string, references: ReferenceAsset[] = []) {
  // LLM 端点由部署方显式配置；不再内置任何第三方/其他项目的默认地址
  const baseUrl = process.env.LLM_BASE_URL || '';
  const key = process.env.LLM_API_KEY || '';
  const model = process.env.LLM_MODEL || 'gpt-4o-mini';
  let remaining = MAX_REFERENCE_BYTES;
  const referenceParts: Array<{ type: 'text' | 'image_url'; text?: string; image_url?: { url: string } }> = [];
  const referenceNames: string[] = [];

  for (const asset of references) {
    const filePath = join(assetDir, asset.file_key);
    if (!existsSync(filePath) || !asset.mime_type.startsWith('image/') || remaining <= 0) continue;
    const bytes = await readFile(filePath);
    if (bytes.length > remaining) continue;
    remaining -= bytes.length;
    referenceNames.push(`${asset.name}${asset.category ? `（${asset.category}）` : ''}`);
    referenceParts.push({ type: 'image_url', image_url: { url: `data:${asset.mime_type};base64,${bytes.toString('base64')}` } });
  }

  const prompt = [
    `品牌：${brand}`, `平台：${platform}`, `主题：${topic}`,
    referenceNames.length ? `参考原始素材：${referenceNames.join('、')}` : '本次没有提供参考原始素材',
    '请基于可见的参考素材（如有）和主题输出 JSON，字段为 title、body、image_prompt。不要输出 Markdown 代码围栏。',
  ].join('\n');
  const userContent = referenceParts.length ? [{ type: 'text', text: prompt }, ...referenceParts] : prompt;

  // 无参考素材时走多协议适配器（LLM_PROTOCOL 生效）；有图片参考时走 openai-compatible 视觉链路
  if (!referenceParts.length) {
    const { getLLMAdapter } = await import('@brandpilot/adapters');
    return await getLLMAdapter().generateCopy(brand, topic, platform);
  }
  if (!baseUrl) throw new Error('带图片参考的创作需要配置 LLM_BASE_URL（OpenAI 兼容端点），未发起外部调用');

  const response = await fetch(`${baseUrl.replace(/\/$/, '')}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: `Bearer ${key}` } : {}) },
    body: JSON.stringify({
      model, temperature: 0.7,
      messages: [
        { role: 'system', content: '你是品牌内容编辑。输出简洁、真实、可审核的内容。' },
        { role: 'user', content: userContent },
      ],
    }),
  });
  if (!response.ok) throw new Error(`LLM error: ${await response.text()}`);
  const data: any = await response.json();
  return parseLLMContent(data?.choices?.[0]?.message?.content || '');
}

async function createGeneratedImages(contentId: string, brandId: string, prompt: string): Promise<string[]> {
  if (!prompt) return [];
  const task = (await db.insert(generationTasks).values({
    content_id: contentId, generation_type: 'image', status: 'pending',
    provider: process.env.IMAGE_GEN_PROVIDER || 'image_gateway',
    model: process.env.IMAGE_GEN_MODEL || process.env.LLM_MODEL || '', prompt,
    started_at: new Date(),
  }).returning())[0];

  try {
    const generated = await getImageAdapter().generateImage(prompt, 1);
    if (!generated.length) {
      await db.update(generationTasks).set({ status: 'failed', error: '未配置可用的图片生成服务', completed_at: new Date() }).where(eq(generationTasks.id, task.id));
      return [];
    }
    await mkdir(assetDir, { recursive: true });
    const ids: string[] = [];
    for (const image of generated) {
      const fileKey = `ai-${randomUUID()}.${image.extension}`;
      await writeFile(join(assetDir, fileKey), image.data);
      const [asset] = await db.insert(assets).values({
        brand_id: brandId, name: `AI生成-${fileKey}`, mime_type: image.mimeType,
        file_key: fileKey, file_size_bytes: image.data.length,
        origin: 'AI_GENERATED', category: 'AI_GENERATED',
      }).returning();
      ids.push(asset.id);
    }
    await db.update(generationTasks).set({ status: 'completed', result: JSON.stringify({ asset_ids: ids }), completed_at: new Date() }).where(eq(generationTasks.id, task.id));
    return ids;
  } catch (error: any) {
    await db.update(generationTasks).set({ status: 'failed', error: error.message, completed_at: new Date() }).where(eq(generationTasks.id, task.id));
    return [];
  }
}

export function createGenerateWorker() {
  return new Worker<GenerateJobData>('generate', async (job) => {
    const { contentId, brandId, brandName, topic, platform, assetIds, includeImage, includeScript } = job.data;
    await db.update(contentItems).set({ status: 'generating', updated_at: new Date() }).where(eq(contentItems.id, contentId));

    try {
      await job.updateProgress(10);
      const selected = assetIds?.length
        ? await db.select({ name: assets.name, category: assets.category, mime_type: assets.mime_type, file_key: assets.file_key })
          .from(assets).where(and(inArray(assets.id, assetIds), eq(assets.is_trashed, false)))
        : [];
      // 持久化真实创作任务（pending → completed/failed），不虚构
      const [copyTask] = await db.insert(generationTasks).values({
        content_id: contentId, generation_type: 'copy', status: 'running',
        provider: process.env.LLM_BASE_URL ? 'llm_gateway' : 'openai', model: process.env.LLM_MODEL || 'gpt-4o-mini',
        prompt: topic, retry_count: job.attemptsMade || 0, started_at: new Date(),
      }).returning();

      const copyResult = await callLLM(brandName, topic, platform, selected);
      await db.update(generationTasks).set({
        status: 'completed', result: JSON.stringify(copyResult), completed_at: new Date(),
      }).where(eq(generationTasks.id, copyTask.id));

      await job.updateProgress(50);
      let scriptBody = '';
      if (includeScript) {
        const [sTask] = await db.insert(generationTasks).values({
          content_id: contentId, generation_type: 'script', status: 'running',
          provider: process.env.LLM_BASE_URL ? 'llm_gateway' : 'openai', model: process.env.LLM_MODEL || 'gpt-4o-mini',
          prompt: `为"${topic}"生成${platform}视频脚本`, started_at: new Date(),
        }).returning();
        try {
          const scriptResult = await callLLM(brandName, `为以下内容生成 ${platform} 视频脚本（分镜/口播稿）：\n\n主题：${topic}\n\n文案：${copyResult.body}`, platform);
          scriptBody = scriptResult.body || scriptResult.title;
          await db.update(generationTasks).set({ status: 'completed', result: scriptBody, completed_at: new Date() }).where(eq(generationTasks.id, sTask.id));
        } catch (e: any) {
          await db.update(generationTasks).set({ status: 'failed', error: e.message, completed_at: new Date() }).where(eq(generationTasks.id, sTask.id));
        }
      }

      await job.updateProgress(75);
      const generatedAssetIds = includeImage ? await createGeneratedImages(contentId, brandId, copyResult.image_prompt) : [];
      const finalAssetIds = [...new Set([...(assetIds || []), ...generatedAssetIds])];
      // 创作完成进入"待合成"（draft），由合成中心真正生成内容包
      await db.update(contentItems).set({
        title: copyResult.title || `生成内容：${topic}`, body: copyResult.body, script: scriptBody,
        asset_ids: finalAssetIds, status: 'draft', generation_id: copyTask.id, updated_at: new Date(),
      }).where(eq(contentItems.id, contentId));
      await job.updateProgress(100);
    } catch (error: any) {
      // 记录失败任务与真实原因
      await db.update(generationTasks).set({
        status: 'failed', error: error.message, retry_count: (job.attemptsMade || 0) + 1, completed_at: new Date(),
      }).where(and(eq(generationTasks.content_id, contentId), eq(generationTasks.status, 'running')));
      await db.update(contentItems).set({ status: 'failed', error: error.message, updated_at: new Date() }).where(eq(contentItems.id, contentId));
      throw error;
    }
  }, { connection, concurrency: 2 });
}
