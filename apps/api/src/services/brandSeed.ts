/**
 * 品牌种子数据：把现有「卖咖啡的熊」升级为完整品牌配置，并创建 ALSVID 电动自行车品牌。
 * 幂等：按 slug/name 查找，已存在则补齐缺失配置，不覆盖用户已修改的字段。
 */
import { eq } from 'drizzle-orm';
import { db } from '../db/index.js';
import { brands } from '../db/schema.js';

const COFFEE_CATEGORIES = [
  { name: '胶囊咖啡', desc: '胶囊产品主图、口味系列、包装细节', usage: 'BOTH' },
  { name: '挂耳咖啡', desc: '挂耳产品、冲泡场景、礼盒装', usage: 'BOTH' },
  { name: '咖啡场景', desc: '居家 / 办公室 / 礼品等使用场景', usage: 'MARKETING' },
  { name: '人物形象', desc: '品牌人物、生活方式模特', usage: 'MARKETING' },
  { name: '产品包装', desc: '包装设计、开箱、陈列', usage: 'MALL' },
];

const ALSVID_CATEGORIES = [
  { name: '产品素材', desc: '整车主图、正侧面、折叠状态、细节图、配件图、不同颜色及配置', usage: 'BOTH' },
  { name: '生活场景', desc: '德国城市通勤、咖啡馆、街道、公园、旅行、家庭生活', usage: 'MARKETING' },
  { name: '技术与卖点', desc: '碳纤维车架、折叠结构、电机、电池、传动系统、轻量化设计', usage: 'BOTH' },
  { name: '品牌营销', desc: '品牌形象、产品发布、新品推广、经销商招商、活动宣传', usage: 'MARKETING' },
  { name: '社交媒体素材', desc: 'Instagram / Facebook / TikTok / 小红书 等平台图片、封面和视频素材', usage: 'MARKETING' },
];

const ALSVID_GATE_RULES = [
  '车架类型是否与标称一致（碳纤维 / 铝合金不得混淆）',
  '折叠结构是否真实存在且位置正确（折叠关节、锁扣）',
  '电机位置是否正确（轮毂 / 中置电机不得错位）',
  '电池安装位置与外形是否符合该车型配置',
  '传动系统（链条 / 皮带 / 齿轮）是否与标称配置一致',
  '整车颜色与配置组合是否为真实在售 SKU',
];

export async function ensureBrandSeeds() {
  // 1) 升级现有咖啡品牌
  const [coffee] = await db.select().from(brands).where(eq(brands.name, '卖咖啡的熊')).limit(1);
  if (coffee) {
    await db.update(brands).set({
      slug: coffee.slug || 'coffeebear',
      emoji: coffee.emoji || '🐻',
      accent: coffee.accent || '#b5651d',
      categories: Array.isArray(coffee.categories) && coffee.categories.length ? coffee.categories : COFFEE_CATEGORIES,
      review_weights: Object.keys(coffee.review_weights || {}).length ? coffee.review_weights : {
        authenticity: 30, brand_fit: 20, quality: 20, composition: 15, platform_fit: 15,
      },
      hard_gate_rules: (coffee.hard_gate_rules as string[])?.length ? coffee.hard_gate_rules : [
        '产品口味与包装是否与标称一致', '品牌 logo / 视觉是否准确',
      ],
      updated_at: new Date(),
    }).where(eq(brands.id, coffee.id));
  }

  // 2) ALSVID（幂等：slug 或 name）
  const [existing] = await db.select().from(brands).where(eq(brands.name, 'ALSVID')).limit(1);
  if (!existing) {
    await db.insert(brands).values({
      name: 'ALSVID',
      slug: 'alsvid',
      emoji: '🚲',
      accent: '#1d6fd8',
      industry: '电动自行车 / 微出行',
      strategy: '轻量化折叠电助力的德国城市通勤品牌；强调碳纤维车架、真实可折叠结构、克制高级的产品视觉。',
      tone: '专业、克制、真实、工程感',
      categories: ALSVID_CATEGORIES,
      prompt_templates: [
        { name: '产品主图', prompt: 'ALSVID 折叠电动自行车产品主图，{color} 配色，{angle} 视角，纯净背景，商业摄影级布光，真实产品结构。' },
        { name: '城市通勤', prompt: '德国城市通勤场景，骑行者骑 ALSVID 折叠电助力车穿过鹅卵石街道与咖啡馆，清晨自然光，纪实风格。' },
        { name: '技术细节', prompt: 'ALSVID 碳纤维折叠关节特写，展示真实机械结构、电机与电池位置，工程产品摄影，浅景深。' },
      ],
      storage_config: { watch_dir: '', nas_archive: '', r2_prefix: 'alsvid/' },
      review_weights: { authenticity: 30, brand_fit: 20, quality: 20, composition: 15, platform_fit: 15 },
      hard_gate_rules: ALSVID_GATE_RULES,
      is_active: true,
    });
  } else {
    // 已存在则只补齐空字段
    const patch: any = { updated_at: new Date() };
    if (!existing.slug) patch.slug = 'alsvid';
    if (!existing.emoji || existing.emoji === '🏷️') patch.emoji = '🚲';
    if (!Array.isArray(existing.categories) || !existing.categories.length) patch.categories = ALSVID_CATEGORIES;
    if (!Array.isArray(existing.hard_gate_rules) || !existing.hard_gate_rules.length) patch.hard_gate_rules = ALSVID_GATE_RULES;
    if (!Object.keys(existing.review_weights || {}).length) patch.review_weights = { authenticity: 30, brand_fit: 20, quality: 20, composition: 15, platform_fit: 15 };
    await db.update(brands).set(patch).where(eq(brands.id, existing.id));
  }
}
