import { getLLMAdapter } from './llm.js';

export interface ScriptResult { script: string; }
export interface ScriptAdapter { generateScript(brand: string, topic: string, platform: string, copy: string): Promise<ScriptResult>; }

export class LLMScriptAdapter implements ScriptAdapter {
  async generateScript(brand: string, topic: string, platform: string, copy: string): Promise<ScriptResult> {
    const llm = getLLMAdapter();
    const result = await (llm as any).generateCopy(brand, `为以下内容生成 ${platform} 视频脚本（分镜/口播稿）：\n\n主题：${topic}\n\n文案：${copy}`, platform);
    return { script: result.body || result.raw };
  }
}

let _script: ScriptAdapter | null = null;
export function getScriptAdapter(): ScriptAdapter {
  if (!_script) _script = new LLMScriptAdapter();
  return _script;
}