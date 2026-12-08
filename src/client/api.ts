import { createParser } from "eventsource-parser";
import { wireOf, type AnswerComponent, type WebSource, type WireCard } from "../shared/answer-catalog.js";
import type { Candle, Capture, KnowledgeGraph, RenderedContext, Stock, StockDetail } from "../shared/model.js";

export interface ChatBody {
  generation: number;
  selection: {
    watch: string[];
    kind: string[];
    include: string[];
    exclude: string[];
    all: boolean;
    section?: string[];
  };
  question: string;
  history: { role: "user" | "assistant"; content: string }[];
  expand?: { origin: string; query: string };
}

export interface CaptureResponse extends Capture {
  loading?: boolean;
}

export interface StatusBody {
  running: boolean;
  latestGeneration: number | null;
  generatedAt: string | null;
  stale: boolean;
  error: string | null;
  captureGeneration?: number | null;
}

async function readError(response: Response): Promise<string> {
  const text = await response.text();
  return text || `请求失败 ${response.status}`;
}

export interface AnswerStreamHandler {
  text(delta: string): void;
  card(surfaceId: string, card: WireCard): void;
  reject(reason: string): void;
  web(sources: WebSource[]): void;
  raw(text: string): void;
}

/**
 * 从 a2ui 事件数据里取出 surface 编号与线路参数
 *
 * 事件数据是一条 createSurface 消息，根组件属性已由服务端填充。
 * 根组件缺失、组件名缺失或线路参数不符合 schema 时直接抛出。
 *
 * :param data: a2ui 事件的 data 字段。
 * :return: surface 编号与解析后的线路卡片。
 * :raises Error: 事件结构不完整或线路参数解析失败。
 */
function card_of(data: string): { surfaceId: string; card: WireCard } {
  const message: unknown = JSON.parse(data);
  if (message === null || typeof message !== "object" || !("createSurface" in message)) {
    throw new Error("a2ui 事件缺少 createSurface");
  }
  const surface = (message as { createSurface: unknown }).createSurface;
  if (surface === null || typeof surface !== "object") {
    throw new Error("a2ui 事件 createSurface 格式不正确");
  }
  const record = surface as { surfaceId?: unknown; components?: unknown };
  if (typeof record.surfaceId !== "string" || !Array.isArray(record.components)) {
    throw new Error("a2ui 事件 createSurface 格式不正确");
  }
  const components = record.components as unknown[];
  const root = components.find((item): item is Record<string, unknown> => (
    item !== null && typeof item === "object" && (item as { id?: unknown }).id === "root"
  ));
  if (!root) {
    throw new Error("a2ui 事件缺少 root 组件");
  }
  const component = root.component;
  if (typeof component !== "string") {
    throw new Error("a2ui 事件 root 组件缺少 component");
  }
  const props = wireOf(component as AnswerComponent, root);
  return { surfaceId: record.surfaceId, card: { component, props } as WireCard };
}

/**
 * 读取问答 SSE 响应并按事件类型交付文本、卡片、拒绝原因、联网资料与原始输出
 *
 * 使用 TextDecoder 处理任意字节分块，保留跨块 UTF-8 字符与多行 data 中的换行。
 * context 事件忽略；收到 done 后立即取消底层读取并结束。
 *
 * :param response: /api/chat 返回的响应；仅接受 2xx 且必须包含可读响应体。
 * :param handler: 事件回调集合，分别接收文本增量、线路卡片、拒绝原因、联网资料与模型原始输出。
 * :return: 收到 done 并结束读取后为 None。
 * :raises Error: 响应非 2xx、响应体缺失、SSE 解析失败、a2ui 解析失败或流结束前未收到 done。
 */
export async function read_answer_stream(response: Response, handler: AnswerStreamHandler): Promise<void> {
  if (!response.ok) {
    throw new Error(await readError(response));
  }
  if (!response.body) {
    throw new Error("问答响应缺少响应体");
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let stream_done = false;
  const parser = createParser({
    onEvent(event) {
      // done 后同一字节块中的后续事件不再交付。
      if (stream_done) {
        return;
      }
      if (event.event === "done") {
        stream_done = true;
        return;
      }
      if (event.event === "context") {
        return;
      }
      if (event.event === "web") {
        handler.web(JSON.parse(event.data) as WebSource[]);
        return;
      }
      if (event.event === "a2ui") {
        const { surfaceId, card } = card_of(event.data);
        handler.card(surfaceId, card);
        return;
      }
      if (event.event === "reject") {
        const body = JSON.parse(event.data) as { reason?: string };
        handler.reject(body.reason ?? "");
        return;
      }
      if (event.event === "raw") {
        handler.raw(event.data);
        return;
      }
      if ((event.event === undefined || event.event === "message") && event.data !== "") {
        handler.text(event.data);
      }
    },
    onError(error) {
      throw error;
    },
  });

  while (true) {
    const read_result = await reader.read();
    if (read_result.done) {
      break;
    }
    // 流式解码保留不完整的 UTF-8 字节，解析错误直接向上抛出。
    parser.feed(decoder.decode(read_result.value, { stream: true }));
    if (stream_done) {
      await reader.cancel();
      return;
    }
  }

  // 自然结束时刷新解码器和解析器，再检查服务端结束标记。
  const remaining = decoder.decode();
  if (remaining !== "") {
    parser.feed(remaining);
  }
  parser.reset({ consume: true });
  if (!stream_done) {
    throw new Error("问答响应缺少 done 事件");
  }
}

export const liveApi = {
  /**
   * 拉取线索墙快照
   *
   * :param generation: 可选的快照版本号；不传时取服务端最新版本。
   * :return: 快照；服务端返回 503 表示数据尚未准备好，返回 null 交给调用方等待重试。
   * :raises Error: 除 503 外的非 2xx 响应。
   */
  async graph(generation?: number): Promise<KnowledgeGraph | null> {
    const query = generation === undefined ? "" : `?generation=${generation}`;
    const response = await fetch(`/api/graph${query}`);
    // 启动阶段的 503 是正常状态，页面会显示等待页并自动重试。
    if (response.status === 503) {
      return null;
    }
    if (!response.ok) {
      throw new Error(await readError(response));
    }
    return response.json() as Promise<KnowledgeGraph>;
  },
  async capture(generation: number, holding: string): Promise<CaptureResponse> {
    const response = await fetch(`/api/capture?generation=${generation}&holding=${encodeURIComponent(holding)}`);
    if (!response.ok) {
      throw new Error(await readError(response));
    }
    return response.json() as Promise<Capture>;
  },
  async stock(code: string, generation: number): Promise<StockDetail> {
    const response = await fetch(`/api/stock/${encodeURIComponent(code)}?generation=${generation}`);
    if (!response.ok) {
      throw new Error(await readError(response));
    }
    return response.json() as Promise<StockDetail>;
  },
  /**
   * 按需读取指数日 K
   *
   * :param code: 带市场后缀的指数代码。
   * :param generation: 快照版本号。
   * :return: 合并实时行情后的指数日 K，实时请求失败时为历史日 K。
   * :raises Error: 响应非 2xx 时抛出，消息为服务端错误文本。
   */
  async indexCandle(code: string, generation: number): Promise<Candle[]> {
    const response = await fetch(`/api/index/${encodeURIComponent(code)}/candles?generation=${generation}`);
    if (!response.ok) {
      throw new Error(await readError(response));
    }
    return response.json() as Promise<Candle[]>;
  },
  async searchStock(query: string): Promise<Stock[]> {
    const response = await fetch(`/api/stock-search?q=${encodeURIComponent(query)}`);
    if (!response.ok) {
      throw new Error(await readError(response));
    }
    return response.json() as Promise<Stock[]>;
  },
  async status(): Promise<StatusBody> {
    const response = await fetch("/api/status");
    if (!response.ok) {
      throw new Error(await readError(response));
    }
    return response.json() as Promise<StatusBody>;
  },
  async refresh(): Promise<void> {
    const response = await fetch("/api/refresh", { method: "POST" });
    if (!response.ok) {
      throw new Error(await readError(response));
    }
  },
  chat(body: ChatBody, signal: AbortSignal): Promise<Response> {
    return fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal,
    });
  },
  /**
   * 拉取当前 selection 对应的已渲染上下文 Markdown
   *
   * :param generation: 快照版本号。
   * :param selection: 上下文选择，形状与 ChatBody 的 selection 相同。
   * :return: 服务端 renderContext 产出的 {markdown, digest}。
   * :raises Error: 响应非 2xx 时抛出，消息为服务端错误文本。
   */
  async context(generation: number, selection: ChatBody["selection"]): Promise<RenderedContext> {
    const response = await fetch("/api/context", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ generation, selection }),
    });
    if (!response.ok) {
      throw new Error(await readError(response));
    }
    return response.json() as Promise<RenderedContext>;
  },
};

export type ClientApi = typeof liveApi;
