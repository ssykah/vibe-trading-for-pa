import { z } from "zod";
import type { AppConfig } from "../config.js";
import type { News } from "../../shared/model.js";

const webResultSchema = z.object({
  Title: z.string().optional(),
  SiteName: z.string().optional(),
  Url: z.string().optional(),
  Summary: z.string().optional(),
  PublishTime: z.string().optional(),
  AuthInfoLevel: z.union([z.string(), z.number()]).optional(),
}).passthrough();

const responseSchema = z.object({
  WebResults: z.array(webResultSchema).optional(),
  Result: z.object({
    WebResults: z.array(webResultSchema).optional(),
  }).nullable().optional(),
}).passthrough();

export class DoubaoError extends Error {
  constructor(status: number, detail: string) {
    super(`豆包搜索失败，状态码 ${status}，${detail}`);
    this.name = "DoubaoError";
  }
}

export class DoubaoClient {
  private readonly url: string;
  private readonly timeoutMs: number;

  constructor(config: AppConfig) {
    this.url = config.doubao.url;
    this.timeoutMs = config.ftshare.timeoutMs;
  }

  private apiKey(): string {
    const value = process.env.DOUBAO_SEARCH_API_KEY;
    if (value === undefined || value === "") {
      throw new Error("缺少环境变量: DOUBAO_SEARCH_API_KEY");
    }
    return value;
  }

  async searchWeb(query: string, count: number, timeRange: string): Promise<News[]> {
    const apiKey = this.apiKey();
    try {
      const response = await fetch(this.url, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          Query: query,
          SearchType: "web",
          Count: count,
          TimeRange: timeRange,
          Filter: { NeedUrl: true },
        }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      if (!response.ok) {
        throw new DoubaoError(response.status, response.statusText);
      }
      const payload = responseSchema.parse(await response.json());
      const rows = payload.WebResults ?? payload.Result?.WebResults ?? [];
      return rows.map((row, index) => {
        const title = row.Title ?? "";
        return {
          id: `doubao-${index}-${title}`,
          title,
          source: row.SiteName ?? "",
          url: row.Url ?? "",
          summary: row.Summary ?? "",
          publishedAt: row.PublishTime ?? "",
          authority: row.AuthInfoLevel === undefined ? "" : String(row.AuthInfoLevel),
          origin: "doubao" as const,
        };
      });
    } catch (cause) {
      console.warn(`豆包搜索失败，按空数据处理: ${query}`, cause);
      return [];
    }
  }
}
