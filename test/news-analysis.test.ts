import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it, vi } from "vitest";
import { loadConfig } from "../src/server/config.js";
import { LlmClient, type ScoreItem } from "../src/server/llm.js";
import { asSectorName, type Fact, type Insight, type ScoredNews, type Sector } from "../src/shared/model.js";

const sector: Sector = { name: asSectorName("A股半导体"), description: "半导体", sectorType: "industry", market: "CN", alias: [] };
const news: ScoredNews = {
  id: "n1",
  title: "报价上调",
  source: "来源",
  url: "https://example.test/n1",
  summary: "中芯国际报价上调",
  publishedAt: "2026-12-01",
  authority: "高",
  origin: "ftshare",
  score: 80,
  reason: "直接影响",
};
const fact: Fact = { id: "f1", sector: sector.name, title: "产能", summary: "产能利用率回升", publishedAt: "2026-12-01", influence: 80 };
const insight: Insight = { id: "i1", sector: sector.name, title: "订单", summary: "订单能见度提高", entity: [], publishedAt: "2026-12-01", influence: 70 };
const scoreItem: ScoreItem = {
  id: news.id,
  title: news.title,
  summary: news.summary,
  source: news.source,
  publishedAt: news.publishedAt,
  authority: news.authority,
  sectors: [{ name: sector.name, keyword: ["产能"] }],
};

const queryPayload = JSON.stringify({ items: [{ query: "晶圆代工产能", reason: "补充产能证据" }] });
const evidencePayload = JSON.stringify({ items: [{ newsId: "n1", summary: "fact:f1#提到产能利用率回升；insight:i1#提到订单能见度提高。" }] });
const malformedPayload = "{\"items\":[\"未闭合}";

async function startLlmUpstream(contentList: string[]): Promise<{ port: number; attempts: () => number; close: () => void }> {
  let attempt = 0;
  const server = createServer((request, response) => {
    request.resume();
    request.on("end", () => {
      const content = contentList[Math.min(attempt, contentList.length - 1)] ?? "";
      attempt += 1;
      const payload = request.url === "/chat/completions"
        ? { choices: [{ message: { content } }] }
        : { output_text: content };
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify(payload));
    });
  });
  const port = await new Promise<number>((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve((server.address() as AddressInfo).port);
    });
  });
  return {
    port,
    attempts: () => attempt,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

function clientAt(port: number): LlmClient {
  process.env.FTSHARE_API_KEY = "test-ft";
  process.env.DOUBAO_SEARCH_API_KEY = "test-doubao";
  process.env.ARK_API_KEY = "test-ark";
  const config = loadConfig();
  config.llm.baseUrl = `http://127.0.0.1:${port}`;
  return new LlmClient(config);
}

describe("新闻分析结构化输出", () => {
  it("返回批量查询和带来源编号的语料摘要", async () => {
    const queryUpstream = await startLlmUpstream([queryPayload]);
    try {
      const client = clientAt(queryUpstream.port);
      await expect(client.planNewsQueries(sector, [news], [fact], [insight])).resolves.toEqual([
        { query: "晶圆代工产能", reason: "补充产能证据" },
      ]);
    } finally {
      queryUpstream.close();
    }
    const evidenceUpstream = await startLlmUpstream([evidencePayload]);
    try {
      const client = clientAt(evidenceUpstream.port);
      await expect(client.summarizeNewsEvidence(sector, [news], [fact], [insight], [])).resolves.toEqual([
        { newsId: "n1", summary: "fact:f1#提到产能利用率回升；insight:i1#提到订单能见度提高。" },
      ]);
    } finally {
      evidenceUpstream.close();
    }
  });

  it("JSON 截断后通过重试获得有效结果", async () => {
    const upstream = await startLlmUpstream([malformedPayload, malformedPayload, queryPayload]);
    try {
      const client = clientAt(upstream.port);
      await expect(client.planNewsQueries(sector, [news], [fact], [insight])).resolves.toEqual([
        { query: "晶圆代工产能", reason: "补充产能证据" },
      ]);
      expect(upstream.attempts()).toBe(3);
    } finally {
      upstream.close();
    }
  });

  it("关键词语义校验连续失败时重试三次并抛出错误", async () => {
    const upstream = await startLlmUpstream([JSON.stringify({ items: [] })]);
    try {
      const client = clientAt(upstream.port);
      await expect(client.generateKeyword(sector, [fact], [insight], [], 15)).rejects.toThrow("关键词数量");
      expect(upstream.attempts()).toBe(4);
    } finally {
      upstream.close();
    }
  });

  it("非关键结构化任务连续失败时返回默认空结果", async () => {
    const upstream = await startLlmUpstream([malformedPayload]);
    try {
      const client = clientAt(upstream.port);
      await expect(client.selectSectorNews(sector.name, [], [news], 3)).resolves.toEqual([]);
      await expect(client.scoreNewsBatch([scoreItem])).resolves.toEqual(new Map());
      await expect(client.planNewsQueries(sector, [news], [fact], [insight])).resolves.toEqual([]);
      await expect(client.summarizeNewsEvidence(sector, [news], [fact], [insight], [])).resolves.toEqual([]);
      expect(upstream.attempts()).toBe(16);
    } finally {
      upstream.close();
    }
  });

  it("摘要超过建议字数时保留原文并告警", async () => {
    const longSummary = `fact:f1#提到${"产能利用率回升".repeat(200)}；insight:i1#提到订单能见度提高。`;
    const upstream = await startLlmUpstream([JSON.stringify({ items: [{ newsId: "n1", summary: longSummary }] })]);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const client = clientAt(upstream.port);
      await expect(client.summarizeNewsEvidence(sector, [news], [fact], [insight], [])).resolves.toEqual([
        { newsId: "n1", summary: longSummary },
      ]);
      expect(upstream.attempts()).toBe(1);
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("超过建议上限 1000"));
    } finally {
      warn.mockRestore();
      upstream.close();
    }
  });

  it("摘要缺少来源编号时保留原文", async () => {
    const upstream = await startLlmUpstream([JSON.stringify({ items: [{ newsId: "n1", summary: "只有没有编号的摘要。" }] })]);
    try {
      const client = clientAt(upstream.port);
      await expect(client.summarizeNewsEvidence(sector, [news], [fact], [insight], [])).resolves.toEqual([
        { newsId: "n1", summary: "只有没有编号的摘要。" },
      ]);
      expect(upstream.attempts()).toBe(1);
    } finally {
      upstream.close();
    }
  });

  it("影响分析连续返回空内容时重试三次并返回空字符串", async () => {
    const upstream = await startLlmUpstream([""]);
    try {
      const client = clientAt(upstream.port);
      await expect(client.analyzeSector(sector, [], [news], [insight], [])).resolves.toBe("");
      expect(upstream.attempts()).toBe(4);
    } finally {
      upstream.close();
    }
  });
});
