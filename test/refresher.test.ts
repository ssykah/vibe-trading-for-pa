import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it, vi } from "vitest";
import { loadConfig } from "../src/server/config.js";
import { LlmClient } from "../src/server/llm.js";
import { beijingClock, dueScheduledRefresh, needRequestRefresh, RefreshRunner } from "../src/server/refresher.js";
import { SnapshotStore } from "../src/server/snapshot.js";
import { DoubaoClient } from "../src/server/source/doubao.js";
import { FtshareClient } from "../src/server/source/ftshare.js";
import { asSectorName, type Snapshot } from "../src/shared/model.js";

const MINUTE = 60000;

describe("刷新触发条件", () => {
  it("请求进入时距上次刷新不足一小时不刷新", () => {
    const now = 1000 * MINUTE;
    expect(needRequestRefresh(now - 30 * MINUTE, now, false, 60)).toBe(false);
  });

  it("请求进入时距上次刷新超过一小时刷新", () => {
    const now = 1000 * MINUTE;
    expect(needRequestRefresh(now - 61 * MINUTE, now, false, 60)).toBe(true);
  });

  it("已有刷新在执行时不重复启动", () => {
    const now = 1000 * MINUTE;
    expect(needRequestRefresh(now - 61 * MINUTE, now, true, 60)).toBe(false);
  });

  it("首次准备尚未开始时不由请求触发", () => {
    expect(needRequestRefresh(0, 1000 * MINUTE, false, 60)).toBe(false);
  });
});

describe("北京时钟", () => {
  it("UTC 22:00 对应北京时间次日 06:00", () => {
    expect(beijingClock(new Date("2026-12-03T22:00:00Z"))).toEqual({ dateKey: "2026-12-04", timeKey: "06:00" });
  });

  it("UTC 15:30 对应北京时间 23:30", () => {
    expect(beijingClock(new Date("2026-12-03T15:30:00Z"))).toEqual({ dateKey: "2026-12-03", timeKey: "23:30" });
  });
});

describe("固定时刻刷新条件", () => {
  const schedule = ["06:00", "10:00", "11:00", "12:00", "13:15", "14:15", "15:30", "19:30"];

  it("当天还没有固定时刻到点时不触发", () => {
    const now = new Date("2026-12-03T21:59:00Z");
    expect(dueScheduledRefresh(schedule, null, now, now.getTime() - 180 * MINUTE, false, 60)).toBeNull();
  });

  it("到点后的检查取最近的固定时刻并执行刷新", () => {
    const now = new Date("2026-12-03T22:07:00Z");
    expect(dueScheduledRefresh(schedule, null, now, now.getTime() - 180 * MINUTE, false, 60))
      .toEqual({ slot: "2026-12-04 06:00", refresh: true });
  });

  it("多个固定时刻已到点时取最近的一个", () => {
    const now = new Date("2026-12-03T04:05:00Z");
    expect(dueScheduledRefresh(schedule, null, now, now.getTime() - 180 * MINUTE, false, 60))
      .toEqual({ slot: "2026-12-03 12:00", refresh: true });
  });

  it("当天已处理过的时刻不重复触发", () => {
    const now = new Date("2026-12-03T22:07:00Z");
    expect(dueScheduledRefresh(schedule, "2026-12-04 06:00", now, now.getTime() - 180 * MINUTE, false, 60)).toBeNull();
  });

  it("距上次刷新不足最小间隔时标记为不刷新", () => {
    const now = new Date("2026-12-03T22:07:00Z");
    expect(dueScheduledRefresh(schedule, null, now, now.getTime() - 30 * MINUTE, false, 60))
      .toEqual({ slot: "2026-12-04 06:00", refresh: false });
  });

  it("距上次刷新达到最小间隔时执行刷新", () => {
    const now = new Date("2026-12-03T22:07:00Z");
    expect(dueScheduledRefresh(schedule, null, now, now.getTime() - 60 * MINUTE, false, 60))
      .toEqual({ slot: "2026-12-04 06:00", refresh: true });
  });

  it("已有刷新在执行时标记为不刷新", () => {
    const now = new Date("2026-12-03T22:07:00Z");
    expect(dueScheduledRefresh(schedule, null, now, now.getTime() - 180 * MINUTE, true, 60))
      .toEqual({ slot: "2026-12-04 06:00", refresh: false });
  });

  it("10:00 完成刷新后 11:00 固定时刻允许执行", () => {
    // 北京时间 10:00 完成刷新，11:00 到达下一个固定时刻，间隔恰好 60 分钟。
    const lastRefreshAt = new Date("2026-12-04T02:00:00Z").getTime();
    const now = new Date("2026-12-04T03:00:00Z");
    expect(dueScheduledRefresh(schedule, "2026-12-04 10:00", now, lastRefreshAt, false, 60))
      .toEqual({ slot: "2026-12-04 11:00", refresh: true });
  });

  it("距上次刷新不足 60 分钟时固定时刻检查不执行", () => {
    // 北京时间 10:00 完成刷新，10:30 的检查落在 10:00 槽位，间隔不足 60 分钟。
    const lastRefreshAt = new Date("2026-12-04T02:00:00Z").getTime();
    const now = new Date("2026-12-04T02:30:00Z");
    expect(dueScheduledRefresh(schedule, null, now, lastRefreshAt, false, 60))
      .toEqual({ slot: "2026-12-04 10:00", refresh: false });
  });
});

const malformedPayload = "{\"items\":[\"未闭合}";
const searchIntentPayload = JSON.stringify({
  items: Array.from({ length: 8 }, (_, index) => ({
    query: `基础化工核心矛盾搜索意图语句 ${index + 1}`,
    where: `需要寻找的事实证据 ${index + 1}`,
  })),
});

function previousSnapshot(): Snapshot {
  return {
    generation: 7,
    generatedAt: "2026-12-01T00:00:00.000Z",
    brief: new Map(),
    stock: new Map(),
    stockByName: new Map(),
    swToSector: new Map(),
    sw: new Map(),
    market: null,
    index: [],
    swMetric: new Map(),
    boardQuote: new Map(),
    calendar: [],
  };
}

async function startRefreshUpstream(criticalFailure: boolean): Promise<{
  port: number;
  attempts: Map<string, number>;
  close: () => void;
}> {
  const attempts = new Map<string, number>();
  const server = createServer((request, response) => {
    let body = "";
    request.setEncoding("utf8");
    request.on("data", (chunk) => {
      body += chunk;
    });
    request.on("end", () => {
      const url = new URL(request.url ?? "/", "http://127.0.0.1");
      if (url.pathname === "/responses") {
        const input = JSON.parse(body) as { text: { format: { name: string } } };
        const name = input.text.format.name;
        attempts.set(name, (attempts.get(name) ?? 0) + 1);
        let content = malformedPayload;
        if (!criticalFailure && name === "sector_search_intent") {
          content = searchIntentPayload;
        }
        response.writeHead(200, { "Content-Type": "application/json" });
        response.end(JSON.stringify({ output_text: content }));
        return;
      }
      if (url.pathname === "/chat/completions") {
        attempts.set("analysis", (attempts.get("analysis") ?? 0) + 1);
        const input = JSON.parse(body) as { messages: { role: string; content: string }[] };
        const review = input.messages[0]?.content.includes("市场复盘研究员") ?? false;
        response.writeHead(200, { "Content-Type": "application/json" });
        response.end(JSON.stringify({ choices: [{ message: { content: review ? "复盘正文" : "" } }] }));
        return;
      }
      if (url.pathname === "/search") {
        response.writeHead(200, { "Content-Type": "application/json" });
        response.end(JSON.stringify({ Result: null }));
        return;
      }

      let data: unknown = [];
      if (url.pathname === "/api/v3/market/data/sector-knowledge/sectors") {
        data = [{ sector_name: "A股基础化工", description: "基础化工", sector_type: "industry", market: "CN", alias: [] }];
      } else if (url.pathname === "/api/v1/market/data/sw-industry/overview" && url.searchParams.get("level") === "1") {
        data = [{ industryCode: "801010.SI", industryName: "基础化工", level: 1 }];
      } else if (url.pathname === "/api/v1/market/data/time/trading-calendar") {
        data = { trade_dates: ["20261130", "20261201", "20261202", "20261203"] };
      } else if (url.pathname === "/api/v3/market/data/semantic-search-news") {
        data = [{
          id: "n1",
          title: "化工品报价上调",
          source: "来源",
          url: "https://example.test/n1",
          summary: "化工品报价上调",
          publish_time: "2026-12-02T07:30:00",
        }];
      }
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ code: 200, data }));
    });
  });
  const port = await new Promise<number>((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve((server.address() as AddressInfo).port);
    });
  });
  return {
    port,
    attempts,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

function runnerAt(port: number, store: SnapshotStore): RefreshRunner {
  process.env.FTSHARE_API_KEY = "test-ft";
  process.env.DOUBAO_SEARCH_API_KEY = "test-doubao";
  process.env.ARK_API_KEY = "test-ark";
  const config = loadConfig();
  config.ftshare.baseUrl = `http://127.0.0.1:${port}`;
  config.ftshare.timeoutMs = 1000;
  config.ftshare.minIntervalMs = 1;
  config.doubao.url = `http://127.0.0.1:${port}/search`;
  config.llm.baseUrl = `http://127.0.0.1:${port}`;
  config.pipeline.sectorConcurrency = 1;
  return new RefreshRunner(config, store, {
    ftshare: new FtshareClient(config),
    doubao: new DoubaoClient(config),
    llm: new LlmClient(config),
    sectorMapPath: "test/sector-map.json",
    now: () => new Date("2026-12-02T00:00:00.000Z"),
  });
}

describe("大模型失败时的快照发布", () => {
  it("搜索意图连续失败时记录更新失败并保留刷新前快照", async () => {
    const upstream = await startRefreshUpstream(true);
    try {
      const store = new SnapshotStore(120);
      const previous = previousSnapshot();
      store.replace(previous);
      const runner = runnerAt(upstream.port, store);
      expect(runner.trigger(new Date("2026-12-02T00:00:00.000Z")).state).toBe("started");
      await vi.waitFor(() => {
        expect(runner.status().running).toBe(false);
      });
      expect(store.current()).toBe(previous);
      expect(runner.status().error).toContain("在生成搜索意图失败");
      expect(runner.status().error).toContain("Unterminated string in JSON");
      expect(upstream.attempts.get("sector_search_intent")).toBe(4);
    } finally {
      upstream.close();
    }
  });

  it("打分和影响分析连续失败时发布带默认空结果的新快照", async () => {
    const upstream = await startRefreshUpstream(false);
    try {
      const store = new SnapshotStore(120);
      const previous = previousSnapshot();
      store.replace(previous);
      const runner = runnerAt(upstream.port, store);
      expect(runner.trigger(new Date("2026-12-02T00:00:00.000Z")).state).toBe("started");
      await vi.waitFor(() => {
        expect(runner.status().running).toBe(false);
      });
      const current = store.current();
      expect(current).not.toBe(previous);
      expect(current?.generation).toBe(1);
      expect(current?.market?.analysis?.currentTradeDate).toBe("2026-12-01");
      expect(current?.rank).toBeInstanceOf(Map);
      expect(current?.calendar).toEqual(["2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03"]);
      const brief = current?.brief.get(asSectorName("A股基础化工"));
      expect(brief?.topNews).toEqual([]);
      expect(brief?.evidence).toEqual([]);
      expect(brief?.analysis).toBe("");
      expect(runner.status().error).toBeNull();
      expect(upstream.attempts.get("sector_search_intent")).toBe(1);
      // 8 条意图命中同一链接，板块内只有 1 批打分，失败重试共 4 次；入选为空，全局不再打分。
      expect(upstream.attempts.get("news_score")).toBe(4);
      expect(upstream.attempts.get("analysis")).toBe(5);
    } finally {
      upstream.close();
    }
  });
});
