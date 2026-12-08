// 把模型流式输出编译成回答事件：文本、填充后的卡片与拒绝原因。
import type { A2uiRequestProcessor, StreamPart } from "@a2ui/agent";
import {
  ANSWER_CATALOG,
  type AnswerComponent,
} from "../shared/answer-catalog.js";
import { HYDRATE, HydrateReject, type AnswerSource } from "./hydrate.js";

export type { AnswerSource } from "./hydrate.js";

export type AnswerEvent =
  | { event: "message"; data: string }
  | { event: "a2ui"; data: string }
  | { event: "reject"; data: string };

interface PendingSurface {
  surfaceId: string;
  components: Map<string, Record<string, unknown>>;
}

/**
 * 读取一次模型回答，按块编译、校验并填充卡片
 *
 * 文本部件直接产出 message 事件。一个卡片块在编译期间会先产出 createSurface，
 * 再随字符串增长产出多条 updateComponents；这里按 surface 累积，等块结束或下一个块开始时
 * 才取出最终根组件，校验结构并填充数据，产出一条 a2ui 事件。
 *
 * :param processor: 绑定回答组件目录的 A2UI 请求处理器。
 * :param source: 本轮上下文对应的节点、快照、日 K 读取函数与联网资料。
 */
export class AnswerStream {
  private readonly stream;
  private pending: PendingSurface | null = null;
  private raw_text = "";

  constructor(
    processor: A2uiRequestProcessor,
    private readonly source: AnswerSource,
  ) {
    this.stream = processor.openStream({ afterRejectedBlock: "continue" });
  }

  get raw(): string {
    return this.raw_text;
  }

  async *feed(delta: string): AsyncIterable<AnswerEvent> {
    this.raw_text += delta;
    yield* this.handle(this.stream.feed(delta));
  }

  async *close(): AsyncIterable<AnswerEvent> {
    yield* this.handle(this.stream.close());
    yield* this.flush();
  }

  private async *handle(parts: StreamPart[]): AsyncIterable<AnswerEvent> {
    let text_buffer = "";
    for (const part of parts) {
      if (part.type === "text") {
        if (this.pending) {
          yield* this.flush();
        }
        text_buffer += part.text;
        continue;
      }
      if (text_buffer !== "") {
        yield { event: "message", data: text_buffer };
        text_buffer = "";
      }
      if (part.type === "error") {
        // 语法错误发生在下一个块，先把上一个已完成的块结算掉，避免错误归到上一个块
        if (this.pending) {
          yield* this.flush();
        }
        yield this.reject(part.error.surfaceId ?? "", part.error.message);
        continue;
      }
      for (const message of part.a2ui) {
        const record = message as Record<string, unknown>;
        if ("createSurface" in record) {
          if (this.pending) {
            yield* this.flush();
          }
          const body = record.createSurface as { surfaceId: string; components: Record<string, unknown>[] };
          this.pending = {
            surfaceId: body.surfaceId,
            components: new Map(body.components.map((item) => [String(item.id), item])),
          };
          continue;
        }
        if ("updateComponents" in record && this.pending) {
          const body = record.updateComponents as { surfaceId: string; components: Record<string, unknown>[] };
          for (const item of body.components) {
            this.pending.components.set(String(item.id), item);
          }
        }
      }
    }
    if (text_buffer !== "") {
      yield { event: "message", data: text_buffer };
    }
  }

  private async *flush(): AsyncIterable<AnswerEvent> {
    const pending = this.pending;
    this.pending = null;
    if (!pending) {
      return;
    }
    const root = pending.components.get("root");
    if (!root) {
      yield this.reject(pending.surfaceId, "缺少 root 组件");
      return;
    }
    const component = String(root.component ?? "");
    if (!(component in ANSWER_CATALOG)) {
      yield this.reject(pending.surfaceId, `未知组件: ${component}`);
      return;
    }
    const name = component as AnswerComponent;
    const spec = ANSWER_CATALOG[name];
    const { component: _component, "@catalogId": _catalog, ...model_props } = root;
    const parsed = spec.model.safeParse(model_props);
    if (!parsed.success) {
      yield this.reject(pending.surfaceId, parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; "));
      return;
    }
    let wire;
    try {
      wire = await HYDRATE[name](parsed.data as never, this.source);
    } catch (cause) {
      if (cause instanceof HydrateReject) {
        yield this.reject(pending.surfaceId, cause.message);
        return;
      }
      throw cause;
    }
    const message = {
      version: "1.0",
      createSurface: {
        surfaceId: pending.surfaceId,
        components: [{ id: "root", component: name, ...wire }],
      },
    };
    yield { event: "a2ui", data: JSON.stringify(message) };
  }

  private reject(surfaceId: string, reason: string): AnswerEvent {
    console.warn(`回答卡片被拒绝 ${surfaceId}: ${reason}`);
    return { event: "reject", data: JSON.stringify({ surfaceId, reason }) };
  }
}
