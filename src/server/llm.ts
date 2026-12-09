import OpenAI from "openai";
import { z } from "zod";
import type { AppConfig } from "./config.js";
import type { MarketAnalysisText, SectorMarketInput } from "./analysis.js";
import { ANALYSIS_PROMPT, NEWS_EVIDENCE_PROMPT, NEWS_QUERY_PROMPT } from "./prompt/analysis.js";
import { SEARCH_INTENT_PROMPT } from "./prompt/keyword.js";
import { SCORE_PROMPT } from "./prompt/score.js";
import {
  NEWS_EVIDENCE_MAX_CHAR,
  NEWS_QUERY_LIMIT,
  type Fact,
  type Insight,
  type SearchIntent,
  type News,
  type NewsEvidence,
  type NewsQuery,
  type ScoredNews,
  type Sector,
  type SectorName,
} from "../shared/model.js";

const searchIntentListSchema = z.object({
  items: z.array(z.object({
    query: z.string().min(1),
    where: z.string().min(1),
  })),
});

const scoreListSchema = z.object({
  items: z.array(z.object({
    id: z.string().min(1),
    score: z.number().min(0).max(100),
    reason: z.string(),
  })),
});

const newsQuerySchema = z.object({
  items: z.array(z.object({
    query: z.string().min(1),
    reason: z.string().min(1),
  })).max(NEWS_QUERY_LIMIT),
});

const newsEvidenceSchema = z.object({
  items: z.array(z.object({
    newsId: z.string().min(1),
    summary: z.string().min(1),
  })),
});

export interface ScoreItem {
  id: string;
  title: string;
  sectors: { name: SectorName; searchIntent: SearchIntent[] }[];
}

/**
 * 构造标题评分的模型输入并生成批内短编号
 *
 * 每条新闻只序列化编号和标题，板块及其实际关联的搜索意图作为评分上下文。
 *
 * :param items: 当前批次的评分候选，id 为新闻键。
 * :return: 包含 news 数组的模型输入，每项仅含 id、title 和 sectors。
 *
 * Sample 输入：``items=[{ id: 'url:https://example.test/a', title: '产能变化', sectors: [{ name: 'A股半导体', searchIntent: [] }] }]``
 * Sample 输出：``{ news: [{ id: '1', title: '产能变化', sectors: [{ name: 'A股半导体', searchIntent: [] }] }] }``
 */
export function score_news_input(items: ScoreItem[]) {
  return {
    news: items.map((item, index) => ({
      id: String(index + 1),
      title: item.title,
      sectors: item.sectors,
    })),
  };
}

function arkApiKey(): string {
  const value = process.env.ARK_API_KEY;
  if (value === undefined || value === "") {
    throw new Error("缺少环境变量: ARK_API_KEY");
  }
  return value;
}

const LLM_MAX_RETRY = 3;

export class LlmClient {
  private readonly client: OpenAI;
  private readonly config: AppConfig;

  constructor(config: AppConfig) {
    this.config = config;
    this.client = new OpenAI({
      apiKey: arkApiKey(),
      baseURL: config.llm.baseUrl,
    });
  }

  /**
   * 在大模型调用或输出校验失败时重试，初次调用后最多再执行三次
   *
   * :param name: 任务名称，用于重试日志。
   * :param work: 单次完整调用与输出校验。
   * :return: 首次通过全部校验的结果。
   * :raises Error: 三次重试仍失败时抛出最后一次错误。
   */
  private async retry<T>(name: string, work: () => Promise<T>): Promise<T> {
    for (let retryCount = 0; ; retryCount += 1) {
      try {
        return await work();
      } catch (cause) {
        if (retryCount >= LLM_MAX_RETRY) {
          throw cause;
        }
        console.warn(`大模型 ${name} 第 ${retryCount + 1} 次重试`, cause);
      }
    }
  }

  /**
   * 在可降级的大模型任务最终失败后返回调用方指定的空结果
   *
   * :param name: 任务名称，用于失败日志。
   * :param work: 已包含重试机制的模型任务。
   * :param empty: 与任务返回类型一致的默认空结果。
   * :return: 模型任务成功时返回其结果，最终失败时返回 empty。
   */
  private async emptyOnFailure<T>(name: string, work: () => Promise<T>, empty: T): Promise<T> {
    try {
      return await work();
    } catch (cause) {
      console.warn(`大模型 ${name} 最终失败，按默认空结果处理`, cause);
      return empty;
    }
  }

  private async complete(model: string, system: string, user: string): Promise<string> {
    return this.retry(model, async () => {
      const response = await this.client.chat.completions.create({
        model,
        messages: [
          { role: "system", content: system },
          { role: "user", content: user },
        ],
      });
      const content = response.choices[0]?.message?.content;
      if (!content) {
        throw new Error("模型返回空内容");
      }
      return content;
    });
  }

  private async structured<T, R>(
    system: string,
    user: string,
    schema: z.ZodType<T>,
    name: string,
    validate: (parsed: T) => R,
  ): Promise<R> {
    return this.retry(name, async () => {
      const response = await this.client.responses.create({
        model: this.config.llm.pipelineModel,
        input: [
          { role: "system", content: system },
          { role: "user", content: user },
        ],
        text: {
          format: {
            type: "json_schema",
            name,
            strict: true,
            schema: z.toJSONSchema(schema),
          },
        },
      });
      if (!response.output_text) {
        throw new Error("模型返回空内容");
      }
      return validate(schema.parse(JSON.parse(response.output_text)));
    });
  }

  async generateSearchIntent(
    sector: Sector,
    fact: Fact[],
    insight: Insight[],
    web: News[],
    count: number,
    system_context: string,
  ): Promise<SearchIntent[]> {
    const user = JSON.stringify({
      count,
      sector: { name: sector.name, description: sector.description },
      fact: fact.map((item) => ({ title: item.title, summary: item.summary })),
      insight: insight.map((item) => ({ title: item.title, summary: item.summary })),
      web: web.map((item) => ({ title: item.title, summary: item.summary })),
    });
    return this.structured(`${SEARCH_INTENT_PROMPT}\n${system_context}`, user, searchIntentListSchema, "sector_search_intent", (parsed) => {
      if (parsed.items.length !== 8) {
        throw new Error(`${sector.name} 搜索意图数量为 ${parsed.items.length}，要求 8`);
      }
      return parsed.items;
    });
  }

  /**
   * 对一批候选新闻执行标题打分并映射回真实新闻键
   *
   * 批内使用 1 到 N 的短编号送入模型，输出校验未知编号、重复编号和缺漏编号，
   * 校验失败触发重试，最终失败按空结果处理。空候选直接返回空映射，不请求模型。
   *
   * :param items: 当前批次的评分候选，id 为新闻键，内容仅含标题和评分上下文。
   * :return: 新闻键到分数和理由的映射，空候选或最终失败时为空映射。
   *
   * Sample 输入：``items=[]``
   * Sample 输出：``new Map()``
   */
  async scoreNewsBatch(items: ScoreItem[]): Promise<Map<string, { score: number; reason: string }>> {
    const result = new Map<string, { score: number; reason: string }>();
    if (items.length === 0) {
      return result;
    }
    // 同一批新闻用 1 到 N 的短编号送入模型，返回后按编号映射回真实新闻 id。
    const byLabel = new Map(items.map((item, index) => [String(index + 1), item.id]));
    const user = JSON.stringify(score_news_input(items));
    return this.emptyOnFailure("新闻打分", () => this.structured(
      SCORE_PROMPT,
      user,
      scoreListSchema,
      "news_score",
      (parsed) => {
        const result = new Map<string, { score: number; reason: string }>();
        for (const item of parsed.items) {
          const id = byLabel.get(item.id);
          if (id === undefined) {
            throw new Error(`打分出现未知编号: ${item.id}`);
          }
          if (result.has(id)) {
            throw new Error(`打分出现重复编号: ${item.id}`);
          }
          result.set(id, { score: item.score, reason: item.reason });
        }
        if (result.size !== items.length) {
          throw new Error(`打分数量 ${result.size} 与候选数量 ${items.length} 不一致`);
        }
        return result;
      },
    ), new Map());
  }

  async planNewsQueries(
    sector: Sector,
    topNews: ScoredNews[],
    fact: Fact[],
    insight: Insight[],
  ): Promise<NewsQuery[]> {
    if (topNews.length === 0) {
      return [];
    }
    const user = JSON.stringify({
      sector: { name: sector.name, description: sector.description },
      news: topNews.map((item) => ({ id: item.id, title: item.title, summary: item.summary })),
      fact: fact.map((item) => ({ id: `fact:${item.id}`, title: item.title, summary: item.summary })),
      insight: insight.map((item) => ({ id: `insight:${item.id}`, title: item.title, summary: item.summary })),
    });
    return this.emptyOnFailure("规划补充查询", () => this.structured(
      NEWS_QUERY_PROMPT,
      user,
      newsQuerySchema,
      "news_query_plan",
      (parsed) => parsed.items,
    ), []);
  }

  async summarizeNewsEvidence(
    sector: Sector,
    topNews: ScoredNews[],
    fact: Fact[],
    insight: Insight[],
    web: News[],
  ): Promise<NewsEvidence[]> {
    if (topNews.length === 0) {
      return [];
    }
    const sources = [
      ...fact.map((item) => ({ id: `fact:${item.id}`, title: item.title, summary: item.summary })),
      ...insight.map((item) => ({ id: `insight:${item.id}`, title: item.title, summary: item.summary })),
      ...web.map((item) => ({ id: `web:${item.id}`, title: item.title, summary: item.summary })),
      ...topNews.map((item) => ({ id: `news:${item.id}`, title: item.title, summary: item.summary })),
    ];
    const user = JSON.stringify({
      sector: { name: sector.name, description: sector.description },
      news: topNews.map((item) => ({ id: item.id, title: item.title, summary: item.summary, score: item.score, reason: item.reason })),
      sources,
    });
    return this.emptyOnFailure("生成语料摘要", () => this.structured(
      NEWS_EVIDENCE_PROMPT,
      user,
      newsEvidenceSchema,
      "news_evidence",
      (parsed) => {
        const byNews = new Map<string, string>();
        for (const item of parsed.items) {
          if (byNews.has(item.newsId)) {
            throw new Error(`新闻语料摘要出现重复编号: ${item.newsId}`);
          }
          // 1000 字只是建议值，超长时保留完整摘要，仅记录告警。
          if (item.summary.length > NEWS_EVIDENCE_MAX_CHAR) {
            console.warn(`新闻 ${item.newsId} 的语料摘要长度为 ${item.summary.length}，超过建议上限 ${NEWS_EVIDENCE_MAX_CHAR}`);
          }
          byNews.set(item.newsId, item.summary);
        }
        return topNews.map((news) => {
          const summary = byNews.get(news.id);
          if (summary === undefined) {
            throw new Error(`新闻 ${news.id} 缺少语料摘要`);
          }
          return { newsId: news.id, summary };
        });
      },
    ), []);
  }

  /**
   * 使用分析模型生成一次行情复盘
   *
   * 用户消息包含八项市场分析文字和 calendar 时间上下文。该方法不经过重试，保证一次复盘只发起一次模型请求。
   *
   * :param text: 市场状态、交易日锚点及本次刷新的统一时间文本。
   * :param previousTradingDay: 是否使用上一交易日复盘标题。
   * :return: 模型生成的复盘正文，不包含标题。
   * :raises Error: SDK 请求失败或模型返回空内容时抛出。
   */
  async reviewMarket(text: MarketAnalysisText, previousTradingDay: boolean): Promise<string> {
    const title = previousTradingDay ? "上一交易日复盘" : "当日复盘";
    const response = await this.client.chat.completions.create({
      model: this.config.llm.analysisModel,
      messages: [
        {
          role: "system",
          content: `你是市场复盘研究员。标题为「${title}」。先读取 calendar 中的北京时间、交易时段和数据口径，再使用用户提供的九项已格式化文字撰写复盘和观察点。不引用原始记录，不补充输入之外的数字。只输出正文，不重复标题。`,
        },
        { role: "user", content: JSON.stringify(text) },
      ],
    });
    const content = response.choices[0]?.message?.content;
    if (!content) {
      throw new Error("模型返回空内容");
    }
    return content;
  }

  async analyzeSector(
    sector: Sector,
    searchIntent: SearchIntent[],
    topNews: ScoredNews[],
    insight: Insight[],
    evidence: NewsEvidence[],
    system_context: string,
    market: SectorMarketInput = { changePct: null, industryStrengthRank: null },
  ): Promise<string> {
    const user = JSON.stringify({
      sector: {
        name: sector.name,
        description: sector.description,
        changePct: market.changePct,
        industryStrengthRank: market.industryStrengthRank,
      },
      searchIntent,
      news: topNews.map((item) => ({
        title: item.title,
        source: item.source,
        publishedAt: item.publishedAt,
        summary: item.summary,
        score: item.score,
        reason: item.reason,
      })),
      insight: insight.map((item) => ({ id: `insight:${item.id}`, title: item.title, summary: item.summary })),
      evidence,
    });
    return this.emptyOnFailure(
      "影响分析",
      () => this.complete(
        this.config.llm.analysisModel,
        `${ANALYSIS_PROMPT}\n${system_context}\n输入 sector.changePct 是板块当日涨跌幅，sector.industryStrengthRank 是所属行业在全市场的强弱排名。分析行情位置时引用这两个字段，空值表示暂无数据。`,
        user,
      ),
      "",
    );
  }

  /**
   * 创建问答用的流式 Chat Completions 请求
   *
   * 保留历史消息顺序和流式回答行为，仅为该请求关闭模型思考。
   *
   * :param system: 系统提示词，由 answerPrompt 生成。
   * :param context: 已渲染的上下文字符串。
   * :param question: 用户当前问题。
   * :param history: 按时间顺序排列的历史问答消息。
   * :return: OpenAI SDK 返回的流式回答迭代器。
   * :raises Error: SDK 请求失败时抛出对应错误。
   */
  async streamAnswer(
    system: string,
    context: string,
    question: string,
    history: { role: "user" | "assistant"; content: string }[],
  ) {
    const full = `${context}\n\n问题：${question}`;
    return this.client.chat.completions.create({
      model: this.config.llm.chatModel,
      stream: true,
      reasoning_effort: "none",
      messages: [
        { role: "system", content: system },
        ...history,
        { role: "user", content: full },
      ],
    });
  }
}
