import { mkdirSync, writeFileSync } from "node:fs";

function readSecret(name: "FTSHARE_API_KEY" | "DOUBAO_SEARCH_API_KEY" | "ARK_API_KEY"): string {
  const value = process.env[name];
  if (value === undefined || value === "") {
    console.error(`缺少环境变量: ${name}`);
    process.exit(1);
  }
  return value;
}

const config = {
  schema_version: 1,
  build: {
    runtime_key: "nodejs20",
    build_script: "build.sh",
    output_dir: "dist",
    environment: {},
    timeout_seconds: 3600,
  },
  runtime: {
    runtime_key: "nodejs20",
    start_script: "run.sh",
    port: 8000,
    environment: {
      PORT: "8000",
      FTSHARE_API_KEY: readSecret("FTSHARE_API_KEY"),
      DOUBAO_SEARCH_API_KEY: readSecret("DOUBAO_SEARCH_API_KEY"),
      ARK_API_KEY: readSecret("ARK_API_KEY"),
    },
  },
};

mkdirSync("deploy", { recursive: true });
writeFileSync("deploy/execution-config.json", `${JSON.stringify(config, null, 2)}\n`);
console.log("已写入 deploy/execution-config.json");
