#!/usr/bin/env node
/**
 * 8888 统一端口代理服务器
 * 聚合所有本地服务到同一端口
 *
 * 路由规则:
 *   /api/*, /health   → BrandPilot API (9102)
 *   /brandpilot/*     → BrandPilot 前端 (5175)
 *   /trading/*        → AIROBOT 交易系统 (9000)
 *   /content/*        → Content OS 内容工作台 (9001)
 *   /llm/*            → LLM 网关 (9002)
 *   /*                → system-hub 聚合中心 (8889)
 */

const http = require('http');
const httpProxy = require('http-proxy');
process.noDeprecation = true;

const PROXY_PORT = 8888;

// 路由表：前缀 → { host, port, stripPrefix }
// stripPrefix=true 时会去掉前缀再转发
const ROUTES = [
  // BrandPilot
  { prefix: '/api',     host: '127.0.0.1', port: 9102, stripPrefix: false },
  { prefix: '/health',  host: '127.0.0.1', port: 9102, stripPrefix: false },
  { prefix: '/brandpilot', host: '127.0.0.1', port: 5175, stripPrefix: true },
  // AIROBOT 交易系统
  { prefix: '/trading', host: '127.0.0.1', port: 9000, stripPrefix: true },
  // LLM 网关
  { prefix: '/llm',     host: '127.0.0.1', port: 9002, stripPrefix: true },
];

const DEFAULT = { host: '127.0.0.1', port: 8889 };

function matchRoute(path) {
  for (const r of ROUTES) {
    if (path === r.prefix || path.startsWith(r.prefix + '/')) {
      return r;
    }
  }
  return null;
}

const proxy = httpProxy.createProxyServer({ ws: true });

proxy.on('error', (err, req, res) => {
  console.error(`[${new Date().toISOString()}] Proxy error:`, err.message);
  if (res && !res.headersSent) {
    res.writeHead(502, { 'Content-Type': 'text/plain' });
    res.end('Bad Gateway');
  }
});

function handleRequest(req, res) {
  const path = req.url || '/';
  const route = matchRoute(path);
  const target = route || DEFAULT;

  if (route && route.stripPrefix) {
    req.url = path.slice(route.prefix.length) || '/';
  }

  console.log(`[${new Date().toISOString()}] ${req.method} ${path} → ${target.host}:${target.port}${req.url}`);
  proxy.web(req, res, { target: `http://${target.host}:${target.port}` });
}

function handleUpgrade(req, socket, head) {
  const path = req.url || '/';
  const route = matchRoute(path);
  const target = route || DEFAULT;

  if (route && route.stripPrefix) {
    req.url = path.slice(route.prefix.length) || '/';
  }

  proxy.ws(req, socket, head, { target: `http://${target.host}:${target.port}` });
}

const server = http.createServer(handleRequest);
server.on('upgrade', handleUpgrade);

server.listen(PROXY_PORT, '0.0.0.0', () => {
  console.log(`system-hub-proxy listening on 0.0.0.0:${PROXY_PORT}`);
  console.log(`  /api/csn/*      → 127.0.0.1:9101 (Content Studio Next API)`);
  console.log(`  /api/*, /health → 127.0.0.1:9102 (BrandPilot API)`);
  console.log(`  /brandpilot/*   → 127.0.0.1:5175 (BrandPilot 前端)`);
  console.log(`  /trading/*      → 127.0.0.1:9000 (AIROBOT 交易系统)`);
  console.log(`  /llm/*          → 127.0.0.1:9002 (LLM 网关)`);
  console.log(`  /*              → 127.0.0.1:8889 (system-hub 聚合中心)`);
});