'use strict';
// 内置静态文件服务：把 studio 目录（viewer.html + 模型 + 贴图）跑在 127.0.0.1 的随机端口上。
// 为什么不用 file://：viewer 用了 importmap + ES module + fetch + 相对路径，file:// 会被 CORS 拦。
const http = require('node:http');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ktx2': 'image/ktx2',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.bin': 'application/octet-stream',
  '.wasm': 'application/wasm',
  '.hdr': 'application/octet-stream',
  '.exr': 'application/octet-stream',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.wav': 'audio/wav',
};

/**
 * 启动静态服务器。root = 含 viewer.html 的目录。
 * @returns {Promise<{server: import('node:http').Server, port: number, root: string}>}
 */
function startStaticServer(root) {
  const ROOT = path.resolve(root);
  const server = http.createServer(async (req, res) => {
    try {
      let urlPath = decodeURIComponent(new URL(req.url, 'http://x').pathname);
      if (urlPath.endsWith('/')) urlPath += 'index.html';
      const full = path.normalize(path.join(ROOT, urlPath));
      // 目录穿越防护
      if (!full.startsWith(ROOT)) {
        res.writeHead(403).end('forbidden');
        return;
      }
      const st = await fsp.stat(full).catch(() => null);
      if (!st || !st.isFile()) {
        res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }).end('not found: ' + urlPath);
        return;
      }
      const type = MIME[path.extname(full).toLowerCase()] || 'application/octet-stream';
      const headers = {
        'content-type': type,
        'cache-control': 'no-store, must-revalidate',
        'access-control-allow-origin': '*',
        'content-length': st.size,
      };
      if (req.method === 'HEAD') {
        res.writeHead(200, headers).end();
        return;
      }
      const buf = await fsp.readFile(full);
      res.writeHead(200, headers).end(buf);
    } catch (e) {
      res.writeHead(500, { 'content-type': 'text/plain; charset=utf-8' }).end('500: ' + e.message);
    }
  });

  return new Promise((resolve) => {
    // 端口 0 = 让系统分配空闲端口，避免与开发用的 8765 冲突
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, port: server.address().port, root: ROOT });
    });
  });
}

module.exports = { startStaticServer };
