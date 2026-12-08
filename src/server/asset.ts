import { existsSync, readFileSync } from "node:fs";

interface ManifestChunk {
  file: string;
  css?: string[];
}

export interface AssetLocation {
  scriptSrc: string;
  styleSrc: string | null;
  root: string;
}

// 生产构建把 manifest 放在 dist 根目录，开发构建放在 __trae_deploy_assets__ 下。
const MANIFEST_CANDIDATES = [
  { manifest: "manifest.json", root: "./" },
  { manifest: "__trae_deploy_assets__/.vite/manifest.json", root: "./__trae_deploy_assets__" },
];

/**
 * 解析前端构建产物清单，返回脚本地址、样式地址和静态文件根目录。
 *
 * :return: 包含 scriptSrc、styleSrc 和 root 的对象；没有样式时 styleSrc 为 null。
 * :raises Error: 找不到构建产物，或清单中缺少 src/client/main.ts 时抛出。
 */
export function resolveAsset(): AssetLocation {
  const found = MANIFEST_CANDIDATES.find((item) => existsSync(item.manifest));
  if (!found) {
    throw new Error("找不到前端构建产物，请先运行 npm run build");
  }
  const manifest = JSON.parse(readFileSync(found.manifest, "utf8")) as Record<string, ManifestChunk>;
  const entry = manifest["src/client/main.tsx"] ?? manifest["src/client/main.ts"];
  if (!entry) {
    throw new Error("manifest.json 中没有 src/client/main.tsx");
  }
  const version = process.env.TRAE_VERSION_ID ?? "local";
  const prefix = `/_assets/${version}`;
  const css = entry.css?.[0];
  return {
    scriptSrc: `${prefix}/${entry.file}`,
    styleSrc: css ? `${prefix}/${css}` : null,
    root: found.root,
  };
}
