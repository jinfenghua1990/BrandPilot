import { getConfig } from '@brandpilot/config';

export type GeneratedImage = { data: Buffer; mimeType: string; extension: string };
export interface ImageAdapter { generateImage(prompt: string, count?: number): Promise<GeneratedImage[]>; }

export class StubImageAdapter implements ImageAdapter {
  async generateImage(_prompt: string, _count = 1): Promise<GeneratedImage[]> {
    console.warn('[ImageAdapter] Stub — no image generation provider configured');
    return [];
  }
}

export class OpenAICompatibleImageAdapter implements ImageAdapter {
  async generateImage(prompt: string, count = 1): Promise<GeneratedImage[]> {
    const config = getConfig();
    const baseUrl = config.IMAGE_GEN_BASE_URL || config.LLM_BASE_URL;
    const apiKey = config.IMAGE_GEN_API_KEY || config.LLM_API_KEY;
    const response = await fetch(`${baseUrl.replace(/\/$/, '')}/images/generations`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
      },
      body: JSON.stringify({ model: config.IMAGE_GEN_MODEL || config.LLM_MODEL, prompt, n: count, response_format: 'b64_json' }),
    });
    if (!response.ok) throw new Error(`图片生成网关返回 ${response.status}`);
    const payload = await response.json() as { data?: Array<{ b64_json?: string; url?: string }> };
    const results: GeneratedImage[] = [];
    for (const item of payload.data ?? []) {
      if (item.b64_json) results.push({ data: Buffer.from(item.b64_json, 'base64'), mimeType: 'image/png', extension: 'png' });
      else if (item.url) {
        const imageResponse = await fetch(item.url);
        if (!imageResponse.ok) throw new Error('图片生成结果下载失败');
        const mimeType = imageResponse.headers.get('content-type')?.split(';')[0] || 'image/png';
        results.push({ data: Buffer.from(await imageResponse.arrayBuffer()), mimeType, extension: mimeType.split('/')[1] || 'png' });
      }
    }
    return results;
  }
}

let _image: ImageAdapter | null = null;
export function getImageAdapter(): ImageAdapter {
  if (!_image) {
    const config = getConfig();
    _image = config.IMAGE_GEN_PROVIDER || config.IMAGE_GEN_BASE_URL || config.IMAGE_GEN_API_KEY
      ? new OpenAICompatibleImageAdapter()
      : new StubImageAdapter();
  }
  return _image;
}
