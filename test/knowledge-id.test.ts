import { describe, expect, it } from "vitest";
import { loadConfig } from "../src/server/config.js";
import { FtshareClient } from "../src/server/source/ftshare.js";

describe("知识编号解析", () => {
  it("保留上游事实和洞察编号", async () => {
    process.env.FTSHARE_API_KEY = "test-ft";
    process.env.DOUBAO_SEARCH_API_KEY = "test-doubao";
    process.env.ARK_API_KEY = "test-ark";
    const client = new FtshareClient(loadConfig());
    const stub = client as unknown as { get: (path: string, query: Record<string, string | number>) => Promise<unknown> };
    stub.get = async (path) => {
      if (path.endsWith("/facts")) {
        return [{ fact_id: "fact-real-001", title: "事实标题", summary: "事实摘要" }];
      }
      return [{ sector_insight_id: "insight-real-001", title: "洞察标题", summary: "洞察摘要", entity: [] }];
    };
    const facts = await client.searchFact("A股半导体" as never, 1);
    const insights = await client.searchInsight("A股半导体" as never, 1);
    expect(facts[0]?.id).toBe("fact-real-001");
    expect(insights[0]?.id).toBe("insight-real-001");
  });
});
