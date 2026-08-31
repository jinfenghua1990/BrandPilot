import { z } from 'zod';
import { existsSync, readFileSync } from 'fs';
import { resolve } from 'path';

function loadDotEnv() {
  const candidates = [resolve(process.cwd(), '.env'), resolve(process.cwd(), '../../.env')];
  const file = candidates.find((path) => existsSync(path));
  if (!file) return;
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!match || match[1] in process.env) continue;
    process.env[match[1]] = match[2].replace(/^(['"])(.*)\1$/, '$2');
  }
}

loadDotEnv();

const envSchema = z.object({
  PORT: z.coerce.number().default(9102),
  DATABASE_URL: z.string().default('postgresql://localhost:5432/brandpilot'),
  REDIS_URL: z.string().default('redis://localhost:6379'),
  JWT_SECRET: z.string().default('brandpilot-dev-secret'),
  LLM_BASE_URL: z.string().default('http://127.0.0.1:9000/_llm_api/v1'),
  LLM_API_KEY: z.string().default(''),
  LLM_MODEL: z.string().default('gpt-4o-mini'),
  // 多协议 LLM 网关（自 5174 迁移）：openai-compatible | anthropic-messages | gemini-generate-content | ollama | airobot-workspace
  LLM_PROTOCOL: z.enum(['openai-compatible', 'anthropic-messages', 'gemini-generate-content', 'ollama', 'airobot-workspace']).default('openai-compatible'),
  IMAGE_GEN_PROVIDER: z.string().default(''),
  IMAGE_GEN_BASE_URL: z.string().default(''),
  IMAGE_GEN_MODEL: z.string().default(''),
  IMAGE_GEN_API_KEY: z.string().default(''),
  ASSET_STORAGE_DIR: z.string().default(''),
});

export type Config = z.infer<typeof envSchema>;

let _config: Config | null = null;

export function getConfig(): Config {
  if (!_config) {
    const result = envSchema.safeParse(process.env);
    if (!result.success) {
      console.error('Config validation failed:', result.error.flatten());
      _config = envSchema.parse({
        PORT: 9102,
        JWT_SECRET: 'brandpilot-dev-secret',
      });
    } else {
      _config = result.data;
    }
    if (!_config.ASSET_STORAGE_DIR) {
      _config.ASSET_STORAGE_DIR = process.cwd() + '/data/assets';
    }
  }
  return _config!;
}
