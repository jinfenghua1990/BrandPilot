import { existsSync } from 'fs';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { join } from 'path';
import { getConfig } from '../config.js';

const execFileP = promisify(execFile);

export type AuditStatus = 'running' | 'passed' | 'failed' | 'skipped';
export type AuditRuleHit = { rule: string; severity: 'warn' | 'block'; message: string; matched: string };
export type AuditResult = { status: AuditStatus; summary: string; rules: AuditRuleHit[]; detail: string };

const AD_LAW_PATTERNS: Array<{ rule: string; severity: 'warn' | 'block'; regex: RegExp }> = [
  { rule: '广告法-绝对化用语', severity: 'block', regex: /最(高|低价|好|佳|大|小|先|优|品质|严格|可靠|值得信赖)|绝对|全网第一|国家级|史无前例|顶级|世界(级|领先)|首选|唯一/g },
  { rule: '广告法-疗效承诺', severity: 'block', regex: /根治|包治|治愈|妙手回春|药到病除|100%有效|无效退款|立竿见影/g },
  { rule: '广告法-虚假宣称', severity: 'warn', regex: /0风险|零副作用|无任何副作用|永不|保证效果/g },
];

const PLATFORM_PATTERNS: Array<{ rule: string; severity: 'warn' | 'block'; regex: RegExp }> = [
  { rule: '平台规则-导流外链', severity: 'block', regex: /(加微信|加V|微信号|vx|VX|私信我|加QQ|企鹅号|抖音号)\s*[:：]?\s*[a-zA-Z0-9_@-]+/g },
  { rule: '平台规则-交易诱导', severity: 'warn', regex: /(点击.*(领|抢|购买)|转发.*抽奖|点赞.*送|限时抢购|清仓|秒杀|最低价)/g },
  { rule: '平台规则-联系方式', severity: 'warn', regex: /(邮箱|电话|手机|e-?mail)\s*[:：]?\s*[0-9a-zA-Z@._+-]+/g },
];

function escapeReg(s: string) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

function brandPatterns(brandName: string | null): Array<{ rule: string; severity: 'warn' | 'block'; regex: RegExp }> {
  const list: Array<{ rule: string; severity: 'warn' | 'block'; regex: RegExp }> = [];
  if (brandName) list.push({ rule: '品牌规范-品牌名一致性', severity: 'warn', regex: new RegExp(`(?:本公司|我们官网|这家店|本店|我司)`, 'g') });
  list.push({ rule: '品牌规范-夸大承诺', severity: 'warn', regex: /(绝对|包你满意|不后悔|非常良心|闭眼入|不踩雷|吊打)/g });
  if (brandName) list.push({ rule: '品牌规范-品牌名使用', severity: 'warn', regex: new RegExp(`(?!${escapeReg(brandName)})${escapeReg(brandName.slice(0, Math.max(2, Math.floor(brandName.length / 2))))}`, 'g') });
  return list;
}

async function tesseractAvailable(): Promise<boolean> {
  try { await execFileP('which', ['tesseract']); return true; } catch { return false; }
}

async function ocrImage(filePath: string): Promise<string> {
  try {
    const { stdout } = await execFileP('tesseract', [filePath, '-', '-l', 'chi_sim+eng', '--psm', '11']);
    return String(stdout).trim();
  } catch (err: any) {
    throw new Error('OCR 失败: ' + (err?.stderr || err?.message || String(err)));
  }
}

export function runTextAudit(text: string, types: string[], brandName: string | null): AuditResult {
  const rules: AuditRuleHit[] = [];
  let blocked = 0;
  const has = (patterns: Array<{ rule: string; severity: 'warn' | 'block'; regex: RegExp }>) => {
    for (const p of patterns) {
      p.regex.lastIndex = 0;
      const m = text.match(p.regex);
      if (m && m.length) {
        rules.push({ rule: p.rule, severity: p.severity, message: p.severity === 'block' ? '命中禁用表述，需人工修改' : '建议复核', matched: m[0] });
        if (p.severity === 'block') blocked++;
      }
    }
  };
  if (types.includes('广告法') || types.includes('广告')) has(AD_LAW_PATTERNS);
  if (types.includes('平台规则') || types.includes('平台')) has(PLATFORM_PATTERNS);
  if (types.includes('品牌规范')) has(brandPatterns(brandName));

  const status: AuditStatus = blocked ? 'failed' : 'passed';
  const summary = blocked
    ? `发现 ${blocked} 条需阻塞的问题` + (rules.length > blocked ? `，${rules.length - blocked} 条建议` : '')
    : `扫描完成，共 ${rules.length} 条记录，无阻塞问题`;
  return { status, summary, rules, detail: text.slice(0, 2000) };
}

export async function runOcrAudit(assetFiles: string[]): Promise<AuditResult> {
  if (!await tesseractAvailable()) {
    return { status: 'skipped', summary: '未配置 OCR 引擎（tesseract），未对图片做文字审核，不虚构通过', rules: [], detail: 'ocr_unavailable' };
  }
  const rules: AuditRuleHit[] = [];
  let blocked = 0;
  for (const filePath of assetFiles) {
    if (!filePath || !existsSync(filePath)) continue;
    let text = '';
    try { text = await ocrImage(filePath); } catch (e: any) { rules.push({ rule: 'OCR-识别失败', severity: 'warn', message: e.message, matched: '' }); continue; }
    const r = runTextAudit(text, ['广告法', '平台'], null);
    for (const h of r.rules) { rules.push(h); if (h.severity === 'block') blocked++; }
    if (text) rules.push({ rule: 'OCR-文本长度', severity: 'warn', message: `识别到 ${text.length} 字符图片文字`, matched: text.slice(0, 40) });
  }
  return {
    status: blocked ? 'failed' : 'passed',
    summary: `OCR 审核完成，${rules.length} 条记录${blocked ? '，存在阻塞' : ''}`,
    rules,
    detail: 'ocr_done',
  };
}

export async function runAudit(input: {
  title: string; body: string; script: string;
  assetFileKeys: string[]; auditTypes: string[]; strictMode: boolean; brandName: string | null;
}): Promise<AuditResult> {
  const text = [input.title, input.body, input.script].filter(Boolean).join('\n');
  const raw = runTextAudit(text, input.auditTypes, input.brandName);
  const wantsOcr = input.auditTypes.map((t) => t.toLowerCase()).includes('ocr') || input.auditTypes.includes('图片');
  const ocr = wantsOcr
    ? await runOcrAudit(input.assetFileKeys.map((k) => join(getConfig().ASSET_STORAGE_DIR, k)))
    : null;

  const allRules = [...raw.rules, ...(ocr?.rules ?? [])];
  const blocking = allRules.filter((r) => input.strictMode ? (r.severity === 'block' || r.severity === 'warn') : r.severity === 'block');
  const status: AuditStatus = blocking.length ? 'failed' : 'passed';
  const parts = [raw.summary];
  if (ocr) parts.push(ocr.summary);
  return { status, summary: parts.join('；'), rules: allRules, detail: `text_rules=${raw.rules.length};ocr=${ocr ? ocr.status : 'not_required'}` };
}