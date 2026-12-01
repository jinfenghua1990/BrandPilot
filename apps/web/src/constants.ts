/**
 * 品牌感知的分类与渠道常量。
 * 分类以服务端 brands[].categories 为准；此处仅作为未配置时的兜底与向后兼容。
 */
export const BATCH_CATS = ['挂耳咖啡', '胶囊咖啡', '咖啡场景', '人物形象', '产品包装'];

export function categoriesOf(brand: any | null | undefined): string[] {
  const configured = brand?.categories;
  if (Array.isArray(configured) && configured.length) {
    return configured.map((c: any) => (typeof c === 'string' ? c : c.name)).filter(Boolean);
  }
  return BATCH_CATS;
}

export function categoryMetaOf(brand: any | null | undefined): { name: string; desc: string; usage: string }[] {
  const configured = brand?.categories;
  if (Array.isArray(configured) && configured.length) {
    return configured.map((c: any) => (typeof c === 'string'
      ? { name: c, desc: '', usage: 'BOTH' }
      : { name: c.name, desc: c.desc || '', usage: c.usage || 'BOTH' }));
  }
  return BATCH_CATS.map((name) => ({ name, desc: '', usage: 'BOTH' }));
}

export const CHANNEL_LABELS: Record<string, string> = {
  xiaohongshu: '小红书', wechat_public: '微信公众号', douyin: '抖音',
  instagram: 'Instagram', facebook: 'Facebook', youtube: 'YouTube', tiktok: 'TikTok',
};

export const CHANNELS = [
  { id: 'xiaohongshu', label: '小红书', region: 'CN', mode: 'api' },
  { id: 'wechat_public', label: '微信公众号', region: 'CN', mode: 'api' },
  { id: 'douyin', label: '抖音', region: 'CN', mode: 'api' },
  { id: 'instagram', label: 'Instagram', region: 'GLOBAL', mode: 'export' },
  { id: 'facebook', label: 'Facebook', region: 'GLOBAL', mode: 'api' },
  { id: 'youtube', label: 'YouTube', region: 'GLOBAL', mode: 'export' },
  { id: 'tiktok', label: 'TikTok', region: 'GLOBAL', mode: 'export' },
] as const;

export const REVIEW_WEIGHTS_DEFAULT = {
  authenticity: 30, brand_fit: 20, quality: 20, composition: 15, platform_fit: 15,
};

export const REVIEW_LABELS: Record<string, string> = {
  authenticity: '产品真实性', brand_fit: '品牌视觉一致性', quality: '图片质量',
  composition: '构图与商业吸引力', platform_fit: '宣发平台适配度',
};

export const REVIEW_STATUS_LABELS: Record<string, string> = {
  PENDING: '待评分', AI_SCORED: 'AI 已评分', APPROVED: '已通过', REJECTED: '已驳回',
};

export const RECOMMEND_LABELS: Record<string, string> = {
  SHORTLIST: '优质推荐', NORMAL: '普通', REJECT: '不建议',
};
