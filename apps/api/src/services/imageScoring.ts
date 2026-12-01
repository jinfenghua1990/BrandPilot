/**
 * AI 图片评分引擎
 *
 * 设计原则（与 BrandPilot 既有「不虚构通过」一致）：
 * - 图片质量 / 构图：用 sharp 做真实的像素级技术分析（分辨率、锐度、曝光、三分法能量分布）。
 * - 产品真实性 / 品牌一致性 / 平台适配：优先调用支持视觉的 LLM；网关不可用时不编造分数，
 *   维度置 null，并强制 hard_gate 需人工确认。
 * - 产品真实性硬性闸门：AI 只能"标记嫌疑"，最终必须人工确认；闸门未过时无论总分多高都不能自动通过。
 * - 重复检测：dHash 感知哈希 + 汉明距离。
 */
import sharp from 'sharp';
import { getConfig } from '@brandpilot/config';

export type Weights = {
  authenticity: number; brand_fit: number; quality: number;
  composition: number; platform_fit: number;
};

export const DEFAULT_WEIGHTS: Weights = {
  authenticity: 30, brand_fit: 20, quality: 20, composition: 15, platform_fit: 15,
};

export type TechnicalResult = {
  width: number;
  height: number;
  quality: number;
  composition: number;
  fingerprint: string;
  metrics: Record<string, number>;
};

export type VisionResult = {
  authenticity: number;
  brand_fit: number;
  platform_fit: number;
  reasoning: string;
  gateFlags: string[];
} | null;

export type ScoreResult = {
  technical: TechnicalResult;
  vision: VisionResult;
  scores: {
    authenticity: number | null; brand_fit: number | null; quality: number;
    composition: number; platform_fit: number | null;
  };
  total: number;
  scoring_source: 'ai+local' | 'local';
  recommendation: 'SHORTLIST' | 'NORMAL' | 'REJECT';
  hard_gate_passed: boolean;
  hard_gate_reason: string;
  ai_reasoning: string;
};

const clamp = (n: number, min = 0, max = 100) => Math.max(min, Math.min(max, n));
const round1 = (n: number) => Math.round(n * 10) / 10;

/** 感知哈希（dHash 64 位）：缩到 9x8 灰度，逐行比较相邻像素。 */
export async function perceptualHash(input: Buffer | string): Promise<string> {
  const { data } = await sharp(input).resize(9, 8, { fit: 'fill' }).greyscale().raw().toBuffer({ resolveWithObject: true });
  let bits = '';
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      bits += data[y * 9 + x] >= data[y * 9 + x + 1] ? '1' : '0';
    }
  }
  // 64 bit → 16 hex
  let hex = '';
  for (let i = 0; i < 64; i += 4) hex += parseInt(bits.slice(i, i + 4), 2).toString(16);
  return hex;
}

/** 汉明距离（相同哈希返回 0；<=5 视为高度相似重复）。 */
export function hammingDistance(a: string, b: string): number {
  if (a.length !== b.length) return 99;
  let d = 0;
  for (let i = 0; i < a.length; i++) {
    let x = parseInt(a[i], 16) ^ parseInt(b[i], 16);
    while (x) { d += x & 1; x >>= 1; }
  }
  return d;
}

/** 锐度：64x64 灰度图上一阶差分绝对值均值（Laplacian 近似），值越大越锐利。 */
async function estimateSharpness(input: Buffer | string): Promise<number> {
  const size = 64;
  const { data } = await sharp(input).resize(size, size, { fit: 'fill' }).greyscale().raw().toBuffer({ resolveWithObject: true });
  let sum = 0; let count = 0;
  for (let y = 1; y < size - 1; y++) {
    for (let x = 1; x < size - 1; x++) {
      const i = y * size + x;
      const lap = Math.abs(4 * data[i] - data[i - 1] - data[i + 1] - data[i - size] - data[i + size]);
      sum += lap; count++;
    }
  }
  return count ? sum / count : 0;
}

/** 三分法能量分布：把图分 3x3，边缘能量落在交点附近给更高构图分。 */
async function estimateComposition(input: Buffer | string): Promise<number> {
  const size = 96;
  const { data } = await sharp(input).resize(size, size, { fit: 'fill' }).greyscale().raw().toBuffer({ resolveWithObject: true });
  let total = 0; const cell = new Array(9).fill(0);
  for (let y = 1; y < size - 1; y++) {
    for (let x = 1; x < size - 1; x++) {
      const i = y * size + x;
      const e = Math.abs(data[i] - data[i + 1]) + Math.abs(data[i] - data[i + size]);
      total += e;
      const cx = Math.min(2, Math.floor(x / (size / 3)));
      const cy = Math.min(2, Math.floor(y / (size / 3)));
      cell[cy * 3 + cx] += e;
    }
  }
  if (!total) return 50;
  // 理想分布：中心与四个交点略高，边缘角略低
  const ideal = [0.07, 0.10, 0.07, 0.10, 0.12, 0.10, 0.07, 0.10, 0.07];
  let deviation = 0;
  for (let i = 0; i < 9; i++) deviation += Math.abs(cell[i] / total - ideal[i]);
  return round1(clamp(100 - deviation * 260));
}

/** 本地技术分析：分辨率 / 锐度 / 曝光 / 构图 / 指纹。全部基于真实像素，不编造。 */
export async function analyzeTechnical(input: Buffer | string): Promise<TechnicalResult> {
  const meta = await sharp(input).metadata();
  const stats = await sharp(input).stats();
  const width = meta.width || 0;
  const height = meta.height || 0;
  const sharpness = await estimateSharpness(input);
  const composition = await estimateComposition(input);
  const fingerprint = await perceptualHash(input);

  const minSide = Math.min(width, height);
  const pixels = width * height;
  // 分辨率：以 768px 短边为商业可用基线，1536px 为优秀
  let resolutionScore: number;
  if (minSide >= 1536) resolutionScore = 100;
  else if (minSide >= 768) resolutionScore = 70 + ((minSide - 768) / (1536 - 768)) * 30;
  else if (minSide >= 480) resolutionScore = 45 + ((minSide - 480) / (768 - 480)) * 25;
  else resolutionScore = (minSide / 480) * 45;

  // 锐度：差分均值 0~15 映射到 0~100
  const sharpnessScore = clamp((sharpness / 15) * 100);
  // 曝光：灰度均值接近 128 且标准差适中（20~70）为佳
  const mean = stats.channels.reduce((s, c) => s + c.mean, 0) / Math.max(1, stats.channels.length);
  const stdev = stats.channels.reduce((s, c) => s + c.stdev, 0) / Math.max(1, stats.channels.length);
  const meanScore = clamp(100 - Math.abs(mean - 128) * 0.7);
  const stdevScore = stdev < 20 ? (stdev / 20) * 70 : stdev <= 75 ? 100 : clamp(100 - (stdev - 75) * 1.5);
  const exposureScore = meanScore * 0.5 + stdevScore * 0.5;

  const quality = round1(resolutionScore * 0.35 + sharpnessScore * 0.4 + exposureScore * 0.25);

  return {
    width, height,
    quality,
    composition: round1(composition),
    fingerprint,
    metrics: {
      pixels,
      sharpness: round1(sharpness),
      mean: round1(mean),
      stdev: round1(stdev),
      resolution: round1(resolutionScore),
      exposure: round1(exposureScore),
    },
  };
}

/** 调用支持视觉的 LLM 做语义评分；网关不可用 / 不支持时返回 null（不编造）。 */
export async function analyzeVision(
  imageBuffer: Buffer,
  mimeType: string,
  brand: { name: string; strategy: string; tone: string; categories: string[]; hardGateRules: string[] },
): Promise<VisionResult> {
  const config = getConfig();
  if (!config.LLM_API_KEY && config.LLM_PROTOCOL !== 'ollama') return null;
  if (config.LLM_PROTOCOL !== 'openai-compatible') return null; // 视觉评分仅对 OpenAI 兼容协议实现
  const base = config.LLM_BASE_URL.replace(/\/+$/, '');
  const b64 = imageBuffer.toString('base64');
  const dataUrl = `data:${mimeType || 'image/png'};base64,${b64}`;

  const gateList = brand.hardGateRules.length
    ? brand.hardGateRules.map((r, i) => `${i + 1}. ${r}`).join('\n')
    : '1. 产品主体结构是否正确（无畸形/错位的车架、折叠结构、电机、传动）';

  const system = `你是品牌图片审核员。只输出 JSON，不要 Markdown 围栏。评估维度均为 0-100 整数。`;
  const user = `品牌：${brand.name}
品牌策略：${brand.strategy || '（未填写）'}
品牌口吻：${brand.tone || '（未填写）'}
产品/场景分类：${brand.categories.join('、') || '（未填写）'}

请对这张图片评分，输出 JSON：
{
  "authenticity": 0-100,  // 产品真实性：车型/车架/折叠结构/电机/配置是否真实准确
  "brand_fit": 0-100,     // 品牌视觉一致性：是否符合上述品牌风格
  "platform_fit": 0-100,  // 宣发平台适配度：是否适合作为商业宣发主图
  "reasoning": "简短说明理由（<=120字）",
  "gate_flags": ["疑似错误", ...]  // 逐条核对以下硬性规则，列出疑似不符项；无则空数组
}

产品真实性硬性核对规则（必须逐条观察）：
${gateList}

注意：宁可保守。看不清或不确定的结构，放入 gate_flags，不要给高分。`;

  try {
    const res = await fetch(`${base}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.LLM_API_KEY}` },
      body: JSON.stringify({
        model: config.LLM_MODEL,
        temperature: 0.2,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: [
            { type: 'text', text: user },
            { type: 'image_url', image_url: { url: dataUrl, detail: 'low' } },
          ] },
        ],
      }),
      signal: AbortSignal.timeout(9000),
    });
    if (!res.ok) return null;
    const data: any = await res.json();
    const content = String(data?.choices?.[0]?.message?.content || '');
    const m = content.match(/\{[\s\S]*\}/);
    if (!m) return null;
    const parsed = JSON.parse(m[0]);
    const num = (v: any) => (typeof v === 'number' && Number.isFinite(v) ? clamp(v) : null);
    const authenticity = num(parsed.authenticity);
    const brand_fit = num(parsed.brand_fit);
    const platform_fit = num(parsed.platform_fit);
    if (authenticity === null && brand_fit === null && platform_fit === null) return null;
    return {
      authenticity: authenticity ?? 0,
      brand_fit: brand_fit ?? 0,
      platform_fit: platform_fit ?? 0,
      reasoning: String(parsed.reasoning || '').slice(0, 300),
      gateFlags: Array.isArray(parsed.gate_flags) ? parsed.gate_flags.map(String).slice(0, 10) : [],
    };
  } catch {
    return null;
  }
}

/** 加权总分：仅在有分数的维度上归一化，避免缺维度被当成 0 分拉低。 */
function weightedTotal(scores: ScoreResult['scores'], w: Weights): number {
  const parts: [number | null, number][] = [
    [scores.authenticity, w.authenticity],
    [scores.brand_fit, w.brand_fit],
    [scores.quality, w.quality],
    [scores.composition, w.composition],
    [scores.platform_fit, w.platform_fit],
  ];
  let sum = 0; let weight = 0;
  for (const [v, weightValue] of parts) {
    if (v !== null) { sum += v * weightValue; weight += weightValue; }
  }
  return weight ? round1(sum / weight) : 0;
}

/**
 * 综合评分。硬闸门：gate_flags 非空 → hard_gate_passed=false，无论总分直接 REJECT；
 * 无视觉评分时真实性无法确认 → hard_gate_passed=false（需人工确认）。
 */
export async function scoreImage(
  imageBuffer: Buffer,
  mimeType: string,
  opts: {
    brand: { name: string; strategy: string; tone: string; categories: string[]; hardGateRules: string[] };
    weights?: Partial<Weights>;
    vision?: boolean;
  },
): Promise<ScoreResult> {
  const w: Weights = { ...DEFAULT_WEIGHTS, ...(opts.weights || {}) };
  const technical = await analyzeTechnical(imageBuffer);
  const vision = opts.vision === false ? null : await analyzeVision(imageBuffer, mimeType, opts.brand);

  const scores: ScoreResult['scores'] = {
    authenticity: vision?.authenticity ?? null,
    brand_fit: vision?.brand_fit ?? null,
    quality: technical.quality,
    composition: technical.composition,
    platform_fit: vision?.platform_fit ?? null,
  };
  const total = weightedTotal(scores, w);

  let hard_gate_passed = true;
  let hard_gate_reason = '';
  if (!vision) {
    hard_gate_passed = false;
    hard_gate_reason = '未获得 AI 视觉判定：产品真实性（车架/折叠结构/电机/配置）需人工确认后才能通过。';
  } else if (vision.gateFlags.length) {
    hard_gate_passed = false;
    hard_gate_reason = `AI 标记疑似产品失真：${vision.gateFlags.join('；')}。按硬性规则，图片即使美观也不得直接通过。`;
  }

  let recommendation: ScoreResult['recommendation'] = 'NORMAL';
  if (!hard_gate_passed) recommendation = 'REJECT';
  else if (total >= 80) recommendation = 'SHORTLIST';

  return {
    technical, vision, scores, total,
    scoring_source: vision ? 'ai+local' : 'local',
    recommendation,
    hard_gate_passed,
    hard_gate_reason,
    ai_reasoning: vision?.reasoning || '视觉审核通道未返回有效结果，仅完成本地技术评分。',
  };
}
