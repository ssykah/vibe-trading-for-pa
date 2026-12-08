import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import type { AppConfig } from "../src/server/config.js";
import { DoubaoClient } from "../src/server/source/doubao.js";
import { FtshareClient } from "../src/server/source/ftshare.js";

async function startUpstream(handler: RequestListener): Promise<{ port: number; close: () => void }> {
  const server = createServer(handler);
  const port = await new Promise<number>((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve((server.address() as AddressInfo).port);
    });
  });
  return {
    port,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

// 启动一个永不响应的本地上游，让真实客户端走到超时分支。
function startSilentUpstream(): Promise<{ port: number; close: () => void }> {
  return startUpstream(() => {});
}

function startStatusUpstream(status: number): Promise<{ port: number; close: () => void }> {
  return startUpstream((_request, response) => {
    response.writeHead(status);
    response.end();
  });
}

function startJsonUpstream(payload: unknown): Promise<{ port: number; close: () => void }> {
  return startUpstream((_request, response) => {
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify(payload));
  });
}

function configOf(port: number): AppConfig {
  return {
    ftshare: { baseUrl: `http://127.0.0.1:${port}`, timeoutMs: 30, minIntervalMs: 0 },
    doubao: { url: `http://127.0.0.1:${port}/search`, count: 1, timeRange: "1d" },
  } as unknown as AppConfig;
}

describe("因子按交易日回退", () => {
  it("当日未生成时取最近有数据的交易日", async () => {
    process.env.FTSHARE_API_KEY = "test-ft";
    const requested: string[] = [];
    const upstream = await startUpstream((request, response) => {
      const url = new URL(request.url ?? "", "http://127.0.0.1");
      const date = url.searchParams.get("trade_date") ?? "";
      requested.push(date);
      if (date === "20261204") {
        response.writeHead(200, { "Content-Type": "application/json" });
        response.end(JSON.stringify({ code: 200, data: { values: { ma_qfq_20: 100 } } }));
        return;
      }
      response.writeHead(400, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ code: 400, message: "行情数据源或计算暂不可用", data: null }));
    });
    try {
      const ftshare = new FtshareClient(configOf(upstream.port));
      const result = await ftshare.stockFactorLatest("600176.SH", ["20261208", "20261207", "20261204"]);
      expect(result.tradeDate).toBe("20261204");
      expect(result.values.ma_qfq_20).toBe(100);
      expect(requested).toEqual(["20261208", "20261207", "20261204"]);
    } finally {
      upstream.close();
    }
  });

  it("参数错误不回退，直接抛出", async () => {
    process.env.FTSHARE_API_KEY = "test-ft";
    const upstream = await startUpstream((_request, response) => {
      response.writeHead(400, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ code: 400, message: "无效证券代码", data: null }));
    });
    try {
      const ftshare = new FtshareClient(configOf(upstream.port));
      await expect(ftshare.stockFactorLatest("600176.SH", ["20261208", "20261207"])).rejects.toThrow("无效证券代码");
    } finally {
      upstream.close();
    }
  });

  it("全部候选都没有数据时返回空值", async () => {
    process.env.FTSHARE_API_KEY = "test-ft";
    const upstream = await startUpstream((_request, response) => {
      response.writeHead(400, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ code: 400, message: "目标日期无有效行情", data: null }));
    });
    try {
      const ftshare = new FtshareClient(configOf(upstream.port));
      const result = await ftshare.stockFactorLatest("600176.SH", ["20261208", "20261207"]);
      expect(result.tradeDate).toBe("");
      expect(result.values).toEqual({});
    } finally {
      upstream.close();
    }
  });
});

describe("上游失败按空数据处理", () => {
  it("FTShare 并行的板块语料请求超时都返回空数组", async () => {
    process.env.FTSHARE_API_KEY = "test-ft";
    const upstream = await startSilentUpstream();
    try {
      const ftshare = new FtshareClient(configOf(upstream.port));
      const [fact, insight, news] = await Promise.all([
        ftshare.searchFact("A股半导体", 2),
        ftshare.searchInsight("A股半导体", 2),
        ftshare.searchNews("产能", 2, "2026-12-01", "2026-12-02"),
      ]);
      expect(fact).toEqual([]);
      expect(insight).toEqual([]);
      expect(news).toEqual([]);
    } finally {
      upstream.close();
    }
  }, 20000);

  it("豆包联网语料超时返回空数组", async () => {
    process.env.DOUBAO_SEARCH_API_KEY = "test-doubao";
    const upstream = await startSilentUpstream();
    try {
      const doubao = new DoubaoClient(configOf(upstream.port));
      await expect(doubao.searchWeb("半导体 最新", 2, "1d")).resolves.toEqual([]);
    } finally {
      upstream.close();
    }
  });

  it("豆包联网语料的 Result 为 null 时返回空数组", async () => {
    process.env.DOUBAO_SEARCH_API_KEY = "test-doubao";
    const upstream = await startJsonUpstream({ Result: null });
    try {
      const doubao = new DoubaoClient(configOf(upstream.port));
      await expect(doubao.searchWeb("基础化工 最新", 2, "1d")).resolves.toEqual([]);
    } finally {
      upstream.close();
    }
  });

  it("FTShare 补充语料请求重试失败后返回空数组", async () => {
    process.env.FTSHARE_API_KEY = "test-ft";
    const upstream = await startStatusUpstream(503);
    try {
      const ftshare = new FtshareClient(configOf(upstream.port));
      const [fact, insight, news] = await Promise.all([
        ftshare.searchFact("A股基础化工", 2),
        ftshare.searchInsight("A股基础化工", 2),
        ftshare.searchNews("化工", 2, "2026-12-01", "2026-12-02"),
      ]);
      expect(fact).toEqual([]);
      expect(insight).toEqual([]);
      expect(news).toEqual([]);
    } finally {
      upstream.close();
    }
  }, 20000);

  it("豆包联网语料请求返回错误状态码时返回空数组", async () => {
    process.env.DOUBAO_SEARCH_API_KEY = "test-doubao";
    const upstream = await startStatusUpstream(503);
    try {
      const doubao = new DoubaoClient(configOf(upstream.port));
      await expect(doubao.searchWeb("基础化工 最新", 2, "1d")).resolves.toEqual([]);
    } finally {
      upstream.close();
    }
  });

  it("豆包搜索请求体带 Query 与 TimeRange", async () => {
    process.env.DOUBAO_SEARCH_API_KEY = "test-doubao";
    const bodies: Record<string, unknown>[] = [];
    const upstream = await startUpstream((request, response) => {
      let raw = "";
      request.setEncoding("utf8");
      request.on("data", (chunk) => {
        raw += chunk;
      });
      request.on("end", () => {
        bodies.push(JSON.parse(raw) as Record<string, unknown>);
        response.writeHead(200, { "Content-Type": "application/json" });
        response.end(JSON.stringify({ WebResults: [] }));
      });
    });
    try {
      const doubao = new DoubaoClient(configOf(upstream.port));
      await doubao.searchWeb("光刻胶国产化进展如何", 8, "OneWeek");
      await doubao.searchWeb("光刻胶 验证 进展", 8, "2026-12-01..2026-12-07");
      expect(bodies).toHaveLength(2);
      expect(bodies[0]).toMatchObject({ Query: "光刻胶国产化进展如何", TimeRange: "OneWeek", Count: 8 });
      expect(bodies[1]).toMatchObject({ Query: "光刻胶 验证 进展", TimeRange: "2026-12-01..2026-12-07" });
    } finally {
      upstream.close();
    }
  });

  it("FTShare 补充语料的 data 为 null 时返回空数组", async () => {
    process.env.FTSHARE_API_KEY = "test-ft";
    const upstream = await startJsonUpstream({ code: 200, data: null });
    try {
      const ftshare = new FtshareClient(configOf(upstream.port));
      const [fact, insight, news] = await Promise.all([
        ftshare.searchFact("A股基础化工", 2),
        ftshare.searchInsight("A股基础化工", 2),
        ftshare.searchNews("化工", 2, "2026-12-01", "2026-12-02"),
      ]);
      expect(fact).toEqual([]);
      expect(insight).toEqual([]);
      expect(news).toEqual([]);
    } finally {
      upstream.close();
    }
  });

  it("申万成份股代码统一带市场后缀并保留行业归属", async () => {
    process.env.FTSHARE_API_KEY = "test-ft";
    const upstream = await startJsonUpstream({
      code: 200,
      data: {
        items: [{
          stock_code: "000001",
          stock_name: "平安银行",
          sw_level1_code: "801780.SI",
          sw_level2_code: "801783.SI",
          sw_level3_code: "857831.SI",
        }],
      },
    });
    try {
      const ftshare = new FtshareClient(configOf(upstream.port));
      await expect(ftshare.listSwConstituent("801780.SI")).resolves.toEqual([{
        code: "000001.SZ",
        name: "平安银行",
        swLevel1Code: "801780.SI",
        swLevel2Code: "801783.SI",
        swLevel3Code: "857831.SI",
      }]);
    } finally {
      upstream.close();
    }
  });
});
