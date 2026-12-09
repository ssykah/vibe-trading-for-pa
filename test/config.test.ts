import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadConfig } from "../src/server/config.js";

const SCRATCH = join(process.cwd(), ".scratch", "config-test");

/**
 * 基于 config.json 写出一份修改后的配置文件
 *
 * :param name: 输出文件名。
 * :param edit: 对 chat 配置的修改函数。
 * :return: 写出的配置文件路径。
 */
function config_with(name: string, edit: (chat: Record<string, unknown>) => void): string {
  const raw = JSON.parse(readFileSync("config.json", "utf8")) as { chat: Record<string, unknown> };
  edit(raw.chat);
  mkdirSync(SCRATCH, { recursive: true });
  const path = join(SCRATCH, name);
  writeFileSync(path, JSON.stringify(raw));
  return path;
}

describe("loadConfig 问答配置", () => {
  beforeEach(() => {
    vi.stubEnv("FTSHARE_API_KEY", "test");
    vi.stubEnv("DOUBAO_SEARCH_API_KEY", "test");
    vi.stubEnv("ARK_API_KEY", "test");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("读取联网展开的条数与时间范围", () => {
    const config = loadConfig();
    expect(config.chat.webSearchCount).toBe(8);
    expect(config.chat.webTimeRange).toBe("OneWeek");
  });

  it("读取搜索意图生成使用的语料数量", () => {
    const config = loadConfig();
    expect(config.pipeline.factLimit).toBe(10);
    expect(config.pipeline.insightLimit).toBe(10);
    expect(config.pipeline.influenceLimit).toBe(5);
    expect(config.pipeline.searchIntentPerSector).toBe(8);
    expect(config.pipeline.newsPerSearchIntent).toBe(50);
    expect(config.pipeline.candidatePerSearchIntent).toBe(5);
    expect(config.pipeline.sectorNewsLimit).toBe(3);
    expect(config.pipeline).not.toHaveProperty("keywordPerSector");
    expect(config.pipeline).not.toHaveProperty("newsPerKeyword");
    expect(config.pipeline).not.toHaveProperty("newsWindowHour");
  });

  it("缺少 webSearchCount 时失败", () => {
    const path = config_with("no-count.json", (chat) => {
      delete chat.webSearchCount;
    });
    expect(() => loadConfig(path)).toThrow();
  });

  it("webTimeRange 不在豆包枚举内时失败，日期区间可以通过", () => {
    expect(() => loadConfig(config_with("bad-range.json", (chat) => {
      chat.webTimeRange = "OneHour";
    }))).toThrow();
    expect(loadConfig(config_with("date-range.json", (chat) => {
      chat.webTimeRange = "2026-12-01..2026-12-07";
    })).chat.webTimeRange).toBe("2026-12-01..2026-12-07");
  });
});

describe("loadConfig 刷新配置", () => {
  beforeEach(() => {
    vi.stubEnv("FTSHARE_API_KEY", "test");
    vi.stubEnv("DOUBAO_SEARCH_API_KEY", "test");
    vi.stubEnv("ARK_API_KEY", "test");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("读取八个固定刷新时刻与最小间隔", () => {
    const config = loadConfig();
    expect(config.refreshSchedule).toEqual(["06:00", "10:00", "11:00", "12:00", "13:15", "14:15", "15:30", "19:30"]);
    expect(config.refreshScheduleMinGapMinute).toBe(60);
    expect(config.refreshOnRequestAfterMinute).toBe(60);
    expect(config.refreshCooldownMinute).toBe(30);
  });
});

describe("loadConfig", () => {
  it("缺少密钥时退出且不打印密钥值", () => {
    const secret = "should-not-appear-in-output";
    const child = spawnSync("npx", ["tsx", "-e", "import { loadConfig } from './src/server/config.ts'; loadConfig();"], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        FTSHARE_API_KEY: secret,
        DOUBAO_SEARCH_API_KEY: secret,
        ARK_API_KEY: "",
      },
      encoding: "utf8",
    });
    expect(child.status).not.toBe(0);
    const output = `${child.stdout}${child.stderr}`;
    expect(output).toContain("ARK_API_KEY");
    expect(output).not.toContain(secret);
  });
});
