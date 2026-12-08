import { readFileSync } from "node:fs";
import { z } from "zod";

const SECRET_NAME = ["FTSHARE_API_KEY", "DOUBAO_SEARCH_API_KEY", "ARK_API_KEY"] as const;

const configSchema = z.object({
  refreshOnRequestAfterMinute: z.number().int().positive(),
  refreshSchedule: z.array(z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/)).min(1),
  refreshScheduleMinGapMinute: z.number().int().positive(),
  refreshCooldownMinute: z.number().int().positive(),
  retainMinute: z.number().int().positive(),
  staleAfterMinute: z.number().int().positive(),
  ftshare: z.object({
    baseUrl: z.string().url(),
    timeoutMs: z.number().int().positive(),
    minIntervalMs: z.number().int().positive(),
    concurrency: z.number().int().positive(),
  }),
  doubao: z.object({
    url: z.string().url(),
    count: z.number().int().min(1).max(50),
    timeRange: z.string().min(1),
  }),
  pipeline: z.object({
    market: z.string().min(1),
    sectorConcurrency: z.number().int().positive(),
    factLimit: z.number().int().positive().max(10),
    insightLimit: z.number().int().positive().max(20),
    influenceLimit: z.number().int().positive().max(5),
    minInfluenceExclusive: z.literal(90),
    keywordPerSector: z.number().int().positive().max(15),
    newsPerKeyword: z.literal(2),
    newsWindowHour: z.number().int().positive().max(24),
    sectorNewsLimit: z.number().int().positive().max(3),
    scoreBatchSize: z.number().int().positive().max(10),
    topNewsTotal: z.number().int().positive().max(30),
  }),
  llm: z.object({
    baseUrl: z.string().url(),
    pipelineModel: z.string().min(1),
    analysisModel: z.string().min(1),
    chatModel: z.string().min(1),
    pipelineServiceTier: z.literal("flex"),
    maxContextChar: z.number().int().positive(),
  }),
  quote: z.object({
    candleDay: z.number().int().positive(),
    panelCandleDay: z.number().int().positive(),
    cacheSecond: z.number().int().positive(),
  }),
  chat: z.object({
    ratePerMinute: z.number().int().positive(),
    dailyRequestLimit: z.number().int().positive(),
    webSearchCount: z.number().int().min(1).max(20),
    // 豆包搜索 TimeRange 枚举，另支持 YYYY-MM-DD..YYYY-MM-DD 区间
    webTimeRange: z.union([
      z.enum(["OneDay", "OneWeek", "OneMonth", "OneYear"]),
      z.string().regex(/^\d{4}-\d{2}-\d{2}\.\.\d{4}-\d{2}-\d{2}$/),
    ]),
  }),
});

export type AppConfig = z.infer<typeof configSchema>;

function requireSecret(): void {
  const missing = SECRET_NAME.filter((name) => {
    const value = process.env[name];
    return value === undefined || value === "";
  });
  if (missing.length > 0) {
    console.error(`缺少环境变量: ${missing.join(", ")}`);
    process.exit(1);
  }
}

export function loadConfig(configPath = "config.json"): AppConfig {
  requireSecret();
  const raw = JSON.parse(readFileSync(configPath, "utf8")) as unknown;
  return configSchema.parse(raw);
}

export function portFromEnv(): number {
  const raw = process.env.PORT;
  if (raw === undefined || raw === "") {
    return 8000;
  }
  const port = Number(raw);
  if (!Number.isInteger(port) || port <= 0) {
    throw new Error(`PORT 不是正整数: ${raw}`);
  }
  return port;
}
