import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, resolve, sep } from "node:path";
import { resolveAsset } from "../src/server/asset.js";
import { homePage } from "../src/server/page.js";

const asset = resolveAsset();
const asset_root = resolve(asset.root);
const CONTENT_TYPE: Record<string, string> = {
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
};

/**
 * 返回静态资源的媒体类型
 *
 * :param path: 请求对应的文件路径。
 * :return: 常见前端资源的 Content-Type，未知扩展名使用二进制流。
 */
function content_type(path: string): string {
  return CONTENT_TYPE[extname(path)] ?? "application/octet-stream";
}

// 只提供页面和前端构建产物，所有 API 请求由页面的 mockApi 接管。
const server = createServer(async (request, response) => {
  const url = new URL(request.url ?? "/", "http://127.0.0.1");
  if (url.pathname === "/") {
    response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    response.end(homePage(asset.scriptSrc, asset.styleSrc));
    return;
  }
  if (url.pathname.startsWith("/_assets/")) {
    const relative = url.pathname.replace(/^\/_assets\/[^/]+\//, "");
    const path = resolve(asset_root, relative);
    if (path !== asset_root && !path.startsWith(`${asset_root}${sep}`)) {
      throw new Error(`静态资源路径越界: ${url.pathname}`);
    }
    const body = await readFile(path);
    response.writeHead(200, { "Content-Type": content_type(path) });
    response.end(body);
    return;
  }
  response.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
  response.end("Not Found");
});

server.listen(4173, "127.0.0.1", () => {
  console.log("Mock 页面地址 http://127.0.0.1:4173/?mock=1");
});
