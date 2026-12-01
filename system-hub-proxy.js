#!/usr/bin/env node
/**
 * 8888 统一端口代理服务器
 * 聚合所有本地服务到同一端口
 *
 * 路由规则:
 *   /api/*, /health   → BrandPilot API (9102)
 *   /brandpilot/*     → BrandPilot 前端 (9102)
 *   /*                → 直接托管 system-hub 聚合中心静态页
 *   （AIROBOT/9002 已于 2026-11-19 彻底废弃：原 /trading→NAS 9000 与 /llm→9002 路由均已删除）
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const httpProxy = require('http-proxy');
process.noDeprecation = true;

const PROXY_PORT = 8888;
// 2026-11-19 收敛：导航静态页迁出 AIROBOT 目录（AIROBOT 本机副本已归档），本机只保留 8888 / 9102 / 8089。
const HUB_DIR = '/Users/gino/Projects/system-hub';

// 路由表：前缀 → { host, port, stripPrefix }
const ROUTES = [
  { prefix: '/api',        host: '127.0.0.1', port: 9102, stripPrefix: false },
  { prefix: '/health',     host: '127.0.0.1', port: 9102, stripPrefix: false },
  { prefix: '/brandpilot', host: '127.0.0.1', port: 9102, stripPrefix: true },
];

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
};

function matchRoute(p) {
  for (const r of ROUTES) {
    if (p === r.prefix || p.startsWith(r.prefix + '/')) return r;
  }
  return null;
}

// 直接托管 system-hub 静态页，替代原先反代 8889
function serveHub(req, res) {
  let rel = decodeURIComponent((req.url || '/').split('?')[0]);
  if (rel === '/' || rel === '') rel = '/index.html';
  const filePath = path.normalize(path.join(HUB_DIR, rel));
  if (!filePath.startsWith(HUB_DIR)) {
    res.writeHead(403); res.end('Forbidden'); return;
  }
  fs.readFile(filePath, (err, data) => {
    if (err) {
      // 未知路径回退到 index.html（SPA fallback）
      fs.readFile(path.join(HUB_DIR, 'index.html'), (e2, d2) => {
        if (e2) { res.writeHead(404); res.end('Not Found'); }
        else { res.writeHead(200, { 'Content-Type': MIME['.html'] }); res.end(d2); }
      });
      return;
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(filePath)] || 'application/octet-stream' });
    res.end(data);
  });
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
  const p = req.url || '/';
  const route = matchRoute(p);
  if (route) {
    if (route.stripPrefix) req.url = p.slice(route.prefix.length) || '/';
    console.log(`[${new Date().toISOString()}] ${req.method} ${p} → ${route.host}:${route.port}${req.url}`);
    proxy.web(req, res, { target: `http://${route.host}:${route.port}` });
  } else {
    console.log(`[${new Date().toISOString()}] ${req.method} ${p} → hub(static)`);
    serveHub(req, res);
  }
}

function handleUpgrade(req, socket, head) {
  const p = req.url || '/';
  const route = matchRoute(p);
  if (route) {
    if (route.stripPrefix) req.url = p.slice(route.prefix.length) || '/';
    proxy.ws(req, socket, head, { target: `http://${route.host}:${route.port}` });
  } else {
    // hub 页无 websocket 需求，直接关闭
    socket.destroy();
  }
}

const server = http.createServer(handleRequest);
server.on('upgrade', handleUpgrade);

server.listen(PROXY_PORT, '0.0.0.0', () => {
  console.log(`system-hub-proxy listening on 0.0.0.0:${PROXY_PORT}`);
  console.log(`  /api,/health    → 127.0.0.1:9102 (BrandPilot API)`);
  console.log(`  /brandpilot/*   → 127.0.0.1:9102 (BrandPilot 前端·生产合并)`);
  console.log(`  /*              → 直接托管 system-hub 静态页`);
});
