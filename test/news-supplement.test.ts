import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/server/config.js";
import { collectNewsSupplement } from "../src/server/pipeline.js";
import { DoubaoClient } from "../src/server/source/doubao.js";
import { FtshareClient } from "../src/server/source/ftshare.js";
import { asSectorName, type Fact, type News, type Sector } from "../src/shared/model.js";

const sector: Sector = { name: asSectorName("A股半导体"), description: "半导体", sectorType: "industry", market: "CN", alias: [] };
const fact: Fact = { id: "f1", sector: sector.name, title: "产能", summary: "产能利用率回升", publishedAt: "2026-12-01", influence: 80 };
const start = new Date("2026-12-02T16:00:00Z");
const end = new Date("2026-12-03T16:00:00Z");

function webNews(id: string, publishedAt: string, url = `https://example.test/${id}`): News {
  return { id, title: id, source: "网页", url, summary: "网页摘要", publishedAt, authority: "", origin: "doubao" };
}

describe("新闻补充查询", () => {
  it("每个查询同时补充 FTShare 和联网语料并去重", async () => {
    process.env.FTSHARE_API_KEY = "test-ft";
    process.env.DOUBAO_SEARCH_API_KEY = "test-doubao";
    process.env.ARK_API_KEY = "test-ark";
    const factQueries: string[] = [];
    const webQueries: string[] = [];
    const ftshare = {
      searchFact: async (_sector: string, _limit: number, filter: { keyword?: string }) => {
        factQueries.push(filter.keyword ?? "");
        return [fact];
      },
      searchInsight: async () => [],
    } as unknown as FtshareClient;
    const doubao = {
      searchWeb: async (query: string): Promise<News[]> => {
        webQueries.push(query);
        return [webNews(`web-${query}`, "2026-12-03T08:00:00+08:00", `https://example.test/${query}`)];
      },
    } as unknown as DoubaoClient;
    const result = await collectNewsSupplement(loadConfig(), ftshare, doubao, sector, [
      { query: "产能", reason: "补充产能" },
      { query: "订单", reason: "补充订单" },
    ], start, end);
    expect(factQueries).toEqual(["产能", "订单"]);
    expect(webQueries).toEqual(["产能", "订单"]);
    expect(result.fact).toHaveLength(1);
    expect(result.web).toHaveLength(2);
  });

  it("知识按发布时间倒序合并并保留重复 id 的较新版本", async () => {
    process.env.FTSHARE_API_KEY = "test-ft";
    process.env.DOUBAO_SEARCH_API_KEY = "test-doubao";
    process.env.ARK_API_KEY = "test-ark";
    const oldFact = { ...fact, id: "shared", title: "旧版本", publishedAt: "20261202" };
    const newFact = { ...fact, id: "shared", title: "新版本", publishedAt: "20261203" };
    const compactFact = { ...fact, id: "compact", title: "紧凑日期", publishedAt: "20261203" };
    const naiveFact = { ...fact, id: "naive", title: "无时区时间", publishedAt: "2026-12-03T06:52:53" };
    const unknownFact = { ...fact, id: "unknown", title: "未知日期", publishedAt: "invalid" };
    const ftshare = {
      searchFact: async (_sector: string, _limit: number, filter: { keyword?: string }) => {
        return filter.keyword === "产能" ? [oldFact, compactFact, unknownFact] : [newFact, naiveFact];
      },
      searchInsight: async () => [],
    } as unknown as FtshareClient;
    const doubao = { searchWeb: async () => [] } as unknown as DoubaoClient;
    const result = await collectNewsSupplement(loadConfig(), ftshare, doubao, sector, [
      { query: "产能", reason: "补充产能" },
      { query: "订单", reason: "补充订单" },
    ], start, end);
    expect(result.fact.map((item) => item.id)).toEqual(["naive", "compact", "shared", "unknown"]);
    expect(result.fact.find((item) => item.id === "shared")).toMatchObject({ title: "新版本", publishedAt: "20261203" });
  });

  it("补充联网新闻使用相同时间窗口并按最新排序", async () => {
    process.env.FTSHARE_API_KEY = "test-ft";
    process.env.DOUBAO_SEARCH_API_KEY = "test-doubao";
    process.env.ARK_API_KEY = "test-ark";
    const ftshare = {
      searchFact: async () => [],
      searchInsight: async () => [],
    } as unknown as FtshareClient;
    const doubao = {
      searchWeb: async () => [
        webNews("old", "2026-12-02T23:59:59+08:00"),
        webNews("invalid", "invalid"),
        webNews("zoned", "2026-12-03T08:00:00+08:00"),
        webNews("duplicate", "2026-12-03T07:00:00+08:00", "https://example.test/zoned"),
        webNews("naive", "2026-12-03T23:30:00"),
      ],
    } as unknown as DoubaoClient;
    const result = await collectNewsSupplement(loadConfig(), ftshare, doubao, sector, [
      { query: "产能", reason: "补充产能" },
    ], start, end);
    expect(result.web.map((item) => item.id)).toEqual(["naive", "zoned"]);
  });

  it("全部联网补充失败时返回空语料结构", async () => {
    process.env.FTSHARE_API_KEY = "test-ft";
    process.env.DOUBAO_SEARCH_API_KEY = "test-doubao";
    process.env.ARK_API_KEY = "test-ark";
    const upstream = createServer((request, response) => {
      if (request.url === "/search") {
        response.writeHead(200, { "Content-Type": "application/json" });
        response.end(JSON.stringify({ Result: null }));
        return;
      }
      response.writeHead(503);
      response.end();
    });
    const port = await new Promise<number>((resolve) => {
      upstream.listen(0, "127.0.0.1", () => {
        resolve((upstream.address() as AddressInfo).port);
      });
    });
    try {
      const config = loadConfig();
      config.ftshare.baseUrl = `http://127.0.0.1:${port}`;
      config.ftshare.timeoutMs = 1000;
      config.ftshare.minIntervalMs = 1;
      config.doubao.url = `http://127.0.0.1:${port}/search`;
      const result = await collectNewsSupplement(
        config,
        new FtshareClient(config),
        new DoubaoClient(config),
        { ...sector, name: asSectorName("A股基础化工") },
        [{ query: "化工", reason: "补充化工资讯" }],
        start,
        end,
      );
      expect(result).toEqual({ fact: [], insight: [], web: [] });
    } finally {
      upstream.closeAllConnections();
      upstream.close();
    }
  }, 20000);
});
