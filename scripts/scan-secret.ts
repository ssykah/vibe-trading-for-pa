import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const names = ["FTSHARE_API_KEY", "DOUBAO_SEARCH_API_KEY", "ARK_API_KEY"];
const secrets = names.map((name) => process.env[name] ?? "").filter((value) => value !== "");
if (secrets.length === 0) {
  process.exit(0);
}

function walk(dir: string): void {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    const stat = statSync(path);
    if (stat.isDirectory()) {
      walk(path);
      continue;
    }
    const text = readFileSync(path);
    for (const secret of secrets) {
      if (text.includes(Buffer.from(secret))) {
        console.error(`产物包含密钥: ${path}`);
        process.exit(1);
      }
    }
  }
}

for (const dir of ["dist", "__trae_deploy_assets__"]) {
  walk(dir);
}
