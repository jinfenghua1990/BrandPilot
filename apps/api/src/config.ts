// 兼容 shim：config 实现已上移到 @brandpilot/config 包（2026-08-31 monorepo 边界整理）。
// 保留此文件是为了让 11 处 `from '../config.js'` 引用零改动；副作用（加载 .env）也随包导入一并保留。
export * from '@brandpilot/config';
