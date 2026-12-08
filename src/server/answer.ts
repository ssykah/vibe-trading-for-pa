// 把模型流式输出编译成回答事件：文本、填充后的卡片与拒绝原因。
import type { A2uiRequestProcessor, StreamPart } from "@a2ui/agent";
import {
  ANSWER_CATALOG,
  ZONE_LIMIT,
  type AnswerComponent,
  type TurnMode,
  type ZoneLimit,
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

interface Counts {
  evidence: number;
  conclusion: number;
  major: number;
  expandChoice: number;
  followUp: number;
}

/**
 * 读取一次模型回答，按块编译、校验并填充卡片
 *
 * 文本部件直接产出 message 事件。一个卡片块在编译期间会先产出 createSurface，
 * 再随字符串增长产出多条 updateComponents；这里按 surface 累积，等块结束或下一个块开始时
 * 才取出最终根组件，校验区域数量并填充数据，产出一条 a2ui 事件。
 *
 * :param processor: 绑定回答组件目录的 A2UI 请求处理器。
 * :param source: 本轮上下文对应的节点、快照、日 K 读取函数与联网资料。
 * :param mode: 提问轮或展开轮，决定区域数量上限。
 */
export class AnswerStream {
  private readonly stream;
  private pending: PendingSurface | null = null;
  private raw_text = "";
  private readonly counts: Counts = { evidence: 0, conclusion: 0, major: 0, expandChoice: 0, followUp: 0 };

  constructor(
    processor: A2uiRequestProcessor,
    private readonly source: AnswerSource,
    private readonly mode: TurnMode,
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
    const limit = ZONE_LIMIT[this.mode];
    const over = this.overLimit(name, parsed.data as { level?: string }, limit);
    if (over !== null) {
      yield this.reject(pending.surfaceId, over);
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
    this.count(name, parsed.data as { level?: string });
    const message = {
      version: "1.0",
      createSurface: {
        surfaceId: pending.surfaceId,
        components: [{ id: "root", component: name, ...wire }],
      },
    };
    yield { event: "a2ui", data: JSON.stringify(message) };
  }

  private overLimit(name: AnswerComponent, props: { level?: string }, limit: ZoneLimit): string | null {
    const spec = ANSWER_CATALOG[name];
    if (spec.zone === "evidence" && this.counts.evidence >= limit.evidence) {
      return `论据模块超过 ${limit.evidence} 个`;
    }
    if (spec.zone === "conclusion" && this.counts.conclusion >= limit.conclusion) {
      return `观点卡超过 ${limit.conclusion} 张`;
    }
    if (name === "InsightCard" && props.level === "major" && this.counts.major >= limit.major) {
      return `重要观点卡超过 ${limit.major} 张`;
    }
    if (name === "ExpandChoice" && this.counts.expandChoice >= limit.expandChoice) {
      return limit.expandChoice === 0 ? "展开轮不允许展开方向卡" : "展开方向卡超过 1 张";
    }
    if (name === "FollowUp" && this.counts.followUp >= limit.followUp) {
      return "追问推荐卡超过 1 张";
    }
    return null;
  }

  private count(name: AnswerComponent, props: { level?: string }): void {
    const spec = ANSWER_CATALOG[name];
    if (spec.zone === "evidence") {
      this.counts.evidence += 1;
    }
    if (spec.zone === "conclusion") {
      this.counts.conclusion += 1;
      if (props.level === "major") {
        this.counts.major += 1;
      }
    }
    if (name === "ExpandChoice") {
      this.counts.expandChoice += 1;
    }
    if (name === "FollowUp") {
      this.counts.followUp += 1;
    }
  }

  private reject(surfaceId: string, reason: string): AnswerEvent {
    console.warn(`回答卡片被拒绝 ${surfaceId}: ${reason}`);
    return { event: "reject", data: JSON.stringify({ surfaceId, reason }) };
  }
}
