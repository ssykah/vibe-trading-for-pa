import { writeFileSync } from "node:fs";
import { loadConfig } from "../src/server/config.js";
import { FtshareClient } from "../src/server/source/ftshare.js";
import type { Sector, SwIndustry } from "../src/shared/model.js";

// 申万二级半导体代码按公开分类记为 801081.SI。
// 若运行时 overview 返回的代码不同，刷新会因映射表板块名缺失或代码对不上而失败，这是预期。
const STOP_GRAM = new Set(["其他", "综合", "服务", "制品", "设备", "材料", "行业"]);

function grams(name: string): string[] {
  const result: string[] = [];
  const chars = [...name];
  for (let index = 0; index < chars.length - 1; index += 1) {
    const gram = chars[index] + chars[index + 1];
    if (!STOP_GRAM.has(gram)) {
      result.push(gram);
    }
  }
  return result;
}

function normalizeSector(name: string): string {
  return name.startsWith("A股") ? name.slice(2) : name;
}

function normalizeIndustry(name: string): string {
  return name.replace(/[ⅡⅢ]+$/u, "");
}

interface Candidate {
  sector: string;
  swCode: string;
  swName: string;
  level: number;
  gram: string[];
}

export function matchCandidate(sectorList: Sector[], industryList: SwIndustry[]): Candidate[] {
  const candidate: Candidate[] = [];
  for (const sector of sectorList) {
    const sectorGram = new Set(grams(normalizeSector(sector.name)));
    for (const industry of industryList) {
      const shared = grams(normalizeIndustry(industry.name)).filter((gram) => sectorGram.has(gram));
      if (shared.length === 0) {
        continue;
      }
      candidate.push({
        sector: sector.name,
        swCode: industry.code,
        swName: industry.name,
        level: industry.level,
        gram: [...new Set(shared)],
      });
    }
  }
  return candidate;
}

async function main(): Promise<void> {
  const config = loadConfig();
  const client = new FtshareClient(config);
  const now = new Date();
  const date = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now).replaceAll("-", "");
  const [sectorList, latest] = await Promise.all([
    client.listSector(config.pipeline.market),
    client.latestSwLevel1(date, 10),
  ]);
  const [level2, level3] = await Promise.all([
    client.listSwIndustry(latest.date, 2),
    client.listSwIndustry(latest.date, 3),
  ]);
  console.log(`申万行业日期 ${latest.date}`);
  const candidate = matchCandidate(sectorList, [...latest.rows, ...level2, ...level3]);
  writeFileSync("data/sector-map.candidate.json", `${JSON.stringify(candidate, null, 2)}\n`);
  console.log(`候选 ${candidate.length} 条，已写入 data/sector-map.candidate.json`);
}

if (process.argv[1]?.endsWith("build-sector-map.ts")) {
  void main();
}
