import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { RefObject } from "preact";
import { EDGE_KIND, NODE_KIND } from "../../shared/graph-kind.js";
import { extractStockCodes } from "../../shared/codes.js";
import type { Candle, ChatTurn, GraphNode, NodeId, NodeKind, RenderedContext, Stock, StockDetail } from "../../shared/model.js";
import { read_answer_stream, type ChatBody } from "../api.js";
import { AnswerView, type ChatMessage, type ChatMessageState } from "../answer/answer-view.js";
import { CandleChart } from "../chart/candle-chart.js";
import { AGENT_CONTEXT_DOM_ID, context_block_summary, context_carrier_text } from "../state/context-doc.js";
import {
  api,
  ask_about,
  backTarget,
  capture,
  chat_draft,
  closePanel,
  CONTEXT_DOC,
  density,
  errorText,
  excludeNode,
  font_size,
  graph,
  hideUnlit,
  history,
  hover,
  includeNode,
  lit,
  merged,
  notice,
  openPanel,
  openTarget,
  open_clue,
  open_watch,
  panelOpen,
  quoteByCode,
  request_view,
  reset_selection,
  selection,
  set_density,
  set_font_size,
  set_kind_lit,
  setWatch,
  size,
  status,
  target,
  toggleNode,
  view,
  watch_mode,
  watch_open,
  type Density,
  type FontSize,
} from "../state/store.js";

const NATIVE_POPOVER = typeof HTMLElement !== "undefined"
  && typeof HTMLElement.prototype.showPopover === "function"
  && typeof HTMLElement.prototype.hidePopover === "function";

// 高频问题取自用户提问报告，自选为空时四个问题都与自选无关
const QUICK_QUESTIONS = [
  "帮我分析一下当前大盘行情",
  "复盘最近一个交易日A股，给出3个明日观察点",
  "哪些板块值得关注",
  "股票市盈率怎么看",
];

/**
 * 计算空状态展示的四个快捷问题
 *
 * 自选为空时返回四个通用问题。自选就绪后把最后一个问题替换成与首只自选股相关的问题，
 * 股票名称取自捕获结果，取不到时退回用户输入的代码。
 *
 * :return: 四个问题文本。
 */
function quick_questions(): string[] {
  const watch = selection.value.watch;
  if (watch.length === 0) {
    return QUICK_QUESTIONS;
  }
  const holding = capture.value.holding.find((row) => row.input === watch[0]);
  const name = holding?.stock?.name ?? watch[0];
  return [...QUICK_QUESTIONS.slice(0, 3), `${name}现在估值水平如何`];
}

const FONT_SIZE_OPTIONS: { value: FontSize; label: string; name: string }[] = [
  { value: "sm", label: "A-", name: "小号字体" },
  { value: "md", label: "A", name: "标准字体" },
  { value: "lg", label: "A+", name: "大号字体" },
];

const DENSITY_OPTIONS: { value: Density; label: string }[] = [
  { value: "overview", label: "概览" },
  { value: "standard", label: "标准" },
  { value: "detail", label: "详细" },
];

const KIND_LIST = (Object.keys(NODE_KIND) as NodeKind[]).sort((left, right) => NODE_KIND[left].order - NODE_KIND[right].order);

// 上下文状态栏最多列出前四类线索，其余折叠成「加 N 类」
const CONTEXT_KIND_LIMIT = 4;
const WATCH_SUGGEST_LIMIT = 6;
const HOVER_CARD_WIDTH = 300;
const HOVER_CARD_HEIGHT = 220;
const WALL_HINT_MS = 4000;
const ELAPSED_TICK_MS = 100;
const STICK_GAP_PX = 80;
const COMPOSER_MIN_PX = 42;
const COMPOSER_MAX_PX = 140;

interface LayerAttrs {
  popover?: "auto";
  hidden?: boolean;
}

function format_char(value: number): string {
  return `${(value / 10000).toFixed(1)} 万字`;
}

function format_number(value: number | null | undefined, digits = 2): string {
  return value === null || value === undefined ? "—" : value.toFixed(digits);
}

function format_amount(value: number | null | undefined): string {
  if (value === null || value === undefined) {
    return "—";
  }
  const text = (value / 1e8).toFixed(2);
  return `${text === "-0.00" ? "0.00" : text} 亿元`;
}

function format_shares(value: number | null | undefined): string {
  return value === null || value === undefined ? "—" : `${(value / 1e8).toFixed(2)} 亿股`;
}

function format_percent(value: number | null | undefined): string {
  if (value === null || value === undefined) {
    return "—";
  }
  const rounded = Math.round(value * 100) / 100;
  return `${rounded > 0 ? "+" : ""}${rounded}%`;
}

function layer_attrs(open: boolean): LayerAttrs {
  return NATIVE_POPOVER ? { popover: "auto" } : { hidden: !open };
}

function refresh_data(): void {
  void api.value.refresh().catch((cause: unknown) => {
    errorText.value = cause instanceof Error ? cause.message : String(cause);
  });
}

function doc_of_state(): RenderedContext | null {
  const state = CONTEXT_DOC.value;
  return state.phase === "idle" ? null : state.doc;
}

function is_over_limit(doc: RenderedContext | null): boolean {
  const current_graph = graph.value;
  if (doc === null) {
    return false;
  }
  return doc.digest.degraded.over || (current_graph !== null && doc.digest.char > current_graph.maxContextChar);
}

/**
 * 让弹出层跟随打开状态，并在被浏览器或用户关闭时回写
 *
 * 原生 popover 可用时用 showPopover 与 hidePopover 切换，点击外部与 Escape 由浏览器负责；
 * 不可用时由调用方渲染 hidden 属性，这里绑定文档点击与 Escape 作为降级路径。
 *
 * :param open: 期望的打开状态。
 * :param on_close: 弹出层关闭时调用，用于把状态写回信号或组件状态。
 * :return: 挂到弹出层元素上的引用。
 */
function use_popover_layer(open: boolean, on_close: () => void): RefObject<HTMLElement> {
  const ref = useRef<HTMLElement>(null);

  useEffect(() => {
    const element = ref.current;
    if (!element || !NATIVE_POPOVER) {
      return;
    }
    const shown = element.matches(":popover-open");
    if (open && !shown) {
      element.showPopover();
    }
    if (!open && shown) {
      element.hidePopover();
    }
  }, [open]);

  useEffect(() => {
    const element = ref.current;
    if (!element || !NATIVE_POPOVER) {
      return;
    }
    const on_toggle = (event: Event): void => {
      if ((event as ToggleEvent).newState === "closed") {
        on_close();
      }
    };
    element.addEventListener("toggle", on_toggle);
    return () => element.removeEventListener("toggle", on_toggle);
  }, [on_close]);

  useEffect(() => {
    if (NATIVE_POPOVER || !open) {
      return;
    }
    const on_keydown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        on_close();
      }
    };
    const on_click = (event: MouseEvent): void => {
      const inside = event.target instanceof Element ? event.target.closest(".layer-open") : null;
      if (!inside) {
        on_close();
      }
    };
    document.addEventListener("keydown", on_keydown);
    document.addEventListener("click", on_click);
    return () => {
      document.removeEventListener("keydown", on_keydown);
      document.removeEventListener("click", on_click);
    };
  }, [open, on_close]);

  return ref;
}

/**
 * 渲染对话卡片的空状态
 *
 * 自选为空时给出四个通用快捷问题和添加自选股入口；自选就绪后把最后一个问题换成
 * 与首只自选股相关的问题。点击快捷问题直接发送。
 *
 * :param on_ask: 点击快捷问题时调用，参数为问题文本。
 * :return: 空状态节点。
 */
function ChatEmptyState(props: { on_ask: (question: string) => void }) {
  const empty = selection.value.watch.length === 0;
  return (
    <div class="empty-state">
      <h2>{empty ? "有什么想问的？" : "你的持仓已就绪，有什么想问的？"}</h2>
      <p>{empty ? "先看大盘和板块，添加自选后可以追问个股" : "线索墙已经按默认规则点亮，直接提问即可"}</p>
      <div class="quick-questions">
        {quick_questions().map((question) => (
          <button type="button" key={question} onClick={() => props.on_ask(question)}>{question}</button>
        ))}
      </div>
      {empty ? (
        <button type="button" class="button" onClick={() => open_watch("add")}>添加自选股</button>
      ) : null}
    </div>
  );
}

/**
 * 渲染一条对话消息
 *
 * 用户消息是右对齐气泡；助手消息带头部一行小字与卡片化回答，流式生成且尚无内容时显示呼吸点。
 *
 * :param message: 消息数据，含角色、内容、状态、耗时、回答部件与联网资料。
 * :param active: 是否为最后一条已完成回答，决定引导区按钮是否可用。
 * :param origin: 该助手消息之前最近一条用户消息的原文，用于展开请求。
 * :param on_follow_up: 点击追问推荐时调用。
 * :param on_expand: 选择展开方向并点击开始分析时调用。
 * :return: 消息节点。
 */
function ChatMessageView(props: {
  message: ChatMessage;
  active: boolean;
  origin: string;
  on_follow_up: (question: string) => void;
  on_expand: (origin: string, option: { label: string; query: string }) => void;
}) {
  const item = props.message;
  if (item.role === "user") {
    return <div class="msg user"><div class="bubble">{item.content}</div></div>;
  }
  const label = item.state === "streaming"
    ? `已用 ${(item.elapsed_ms / 1000).toFixed(1)} 秒`
    : item.state === "done"
      ? `总用时 ${(item.elapsed_ms / 1000).toFixed(1)} 秒`
      : item.state === "stopped"
        ? "已停止"
        : "生成失败";
  return (
    <div class="msg bot">
      <header class="msg-head">
        <i class="dot source" aria-hidden="true" />
        <span>线索墙</span>
        <span class="msg-time">{label}</span>
      </header>
      {item.state === "streaming" && item.content === "" && item.parts.length === 0 ? (
        <div class="breathing" role="status" aria-label="正在生成回答"><i /><i /><i /></div>
      ) : null}
      <AnswerView
        message={item}
        active={props.active}
        origin={props.origin}
        on_follow_up={props.on_follow_up}
        on_expand={props.on_expand}
      />
      {item.state === "error" ? <p class="msg-error">{item.error}</p> : null}
    </div>
  );
}

/**
 * 取某条助手消息之前最近一条用户消息的原文
 *
 * 用户气泡在展开轮带「展开：」前缀，这里去掉前缀，得到触发展开方向卡的原问题。
 *
 * :param messages: 当前全部消息。
 * :param index: 助手消息在列表中的下标。
 * :return: 最近一条用户消息的原文；找不到时返回空字符串。
 */
function origin_of(messages: ChatMessage[], index: number): string {
  for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
    const item = messages[cursor];
    if (item && item.role === "user") {
      return item.content.startsWith("展开：") ? item.content.slice(3) : item.content;
    }
  }
  return "";
}

/**
 * 渲染上下文状态栏
 *
 * 正常时列出各类型线索点与计数；服务端自动裁剪后显示裁剪批次；仍超限时显示警示与「管理上下文」入口。
 * 点击状态栏展开上下文详情浮层。
 *
 * :param open: 上下文详情浮层当前是否打开。
 * :param on_toggle: 点击状态栏时调用。
 * :return: 状态栏节点。
 */
function ContextBar(props: { open: boolean; on_toggle: () => void }) {
  const doc = doc_of_state();
  const counts = new Map<NodeKind, number>();
  for (const node of merged.value?.node ?? []) {
    if (lit.value.has(node.id)) {
      counts.set(node.body.kind, (counts.get(node.body.kind) ?? 0) + 1);
    }
  }
  const kinds = KIND_LIST.filter((kind) => counts.has(kind));
  const shown = kinds.slice(0, CONTEXT_KIND_LIMIT);
  const folded = kinds.length - shown.length;
  const degraded = doc?.digest.degraded ?? null;
  const over = is_over_limit(doc);
  const trimmed = degraded !== null && degraded.batch > 0 && !over;
  const total = doc ? doc.digest.char : size.value.char;
  const on_keydown = (event: KeyboardEvent): void => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      props.on_toggle();
    }
  };
  return (
    <div
      class="context-bar"
      role="button"
      tabIndex={0}
      data-marker="prepare_for_agent"
      aria-expanded={props.open}
      aria-label="当前上下文"
      onClick={props.on_toggle}
      onKeyDown={on_keydown}
    >
      {over || trimmed ? (
        <span class="context-warn">
          <span class="warn-mark" aria-hidden="true">!</span>
          {over ? "上下文仍超限" : `已自动裁剪第 ${degraded?.batch ?? 0} 批数据`}
        </span>
      ) : (
        <span class="context-kinds">
          {shown.map((kind) => (
            <span class="context-kind" key={kind}>
              <i class="dot" data-kind={kind} />{NODE_KIND[kind].label} {counts.get(kind)}
            </span>
          ))}
          {folded > 0 ? <span class="context-kind">加 {folded} 类</span> : null}
        </span>
      )}
      <span class="context-total">{format_char(total)}</span>
      {over ? (
        <button
          type="button"
          class="text-button"
          onClick={(event) => {
            event.stopPropagation();
            openPanel("advanced");
          }}
        >管理上下文</button>
      ) : null}
    </div>
  );
}

/**
 * 渲染上下文详情浮层
 *
 * 浮层内列出服务端渲染后的 Markdown 全文与「复制 Markdown」按钮，浮层内的 pre 单独滚动。
 *
 * :param open: 浮层是否打开。
 * :param on_close: 关闭浮层时调用。
 * :return: 浮层节点。
 */
function ContextPopover(props: { open: boolean; on_close: () => void }) {
  const state = CONTEXT_DOC.value;
  const [copied, set_copied] = useState(false);
  const ref = use_popover_layer(props.open, props.on_close);
  const doc = doc_of_state();
  const current_graph = graph.value;
  const degraded = doc?.digest.degraded ?? null;
  const over = is_over_limit(doc);
  const markdown_text = doc ? doc.markdown
    : state.phase === "loading" ? "正在计算上下文…"
    : state.phase === "error" ? "上下文获取失败"
    : "数据准备中";

  // 文档变化后重置复制标记，避免把旧文档的复制结果当成新文档的
  useEffect(() => {
    set_copied(false);
  }, [doc?.markdown]);

  function copy_markdown(): void {
    if (!doc || state.phase !== "ready") {
      return;
    }
    void navigator.clipboard.writeText(doc.markdown).then(() => {
      set_copied(true);
      notice.value = "上下文已复制";
    }).catch((cause: unknown) => {
      errorText.value = cause instanceof Error ? cause.message : String(cause);
    });
  }

  return (
    <section
      id="context-popover"
      class={props.open ? "context-popover layer layer-open" : "context-popover layer"}
      ref={ref}
      {...layer_attrs(props.open)}
      role="dialog"
      aria-label="当前上下文详情"
    >
      <header class="adv-head">
        <strong>当前上下文</strong>
        <span class="context-summary">{context_block_summary(state)}</span>
        <button type="button" class="button" disabled={state.phase !== "ready"} onClick={copy_markdown}>{copied ? "已复制" : "复制 Markdown"}</button>
        <button type="button" class="button" onClick={props.on_close}>关闭</button>
      </header>
      {state.phase === "error" ? <p class="msg-error">{state.message}</p> : null}
      {over && doc && current_graph ? (
        <p class="msg-error">上下文仍超限：{format_char(doc.digest.char)} / {format_char(current_graph.maxContextChar)}</p>
      ) : null}
      {degraded !== null && degraded.batch > 0 ? <p class="context-note">已自动裁剪第 {degraded.batch} 批数据</p> : null}
      {state.phase === "ready" && doc && doc.digest.nodeId.length === 0 ? (
        <p class="context-note">当前没有点亮任何节点</p>
      ) : null}
      <pre class="context-body">{markdown_text}</pre>
    </section>
  );
}

/**
 * 渲染对话主卡片
 *
 * 卡片自上而下是标题栏、消息区、上下文状态栏与输入区。消息区保留多轮历史，
 * 发送时把此前全部已完成的消息作为 history 交给 /api/chat，回答流式追加到最后一条助手消息。
 *
 * :return: 对话卡片节点。
 */
export function ChatPanel() {
  const [messages, set_messages] = useState<ChatMessage[]>([]);
  const [show_back, set_show_back] = useState(false);
  const [context_open, set_context_open] = useState(false);
  const messages_ref = useRef<HTMLDivElement>(null);
  const input_ref = useRef<HTMLTextAreaElement>(null);
  const form_ref = useRef<HTMLFormElement>(null);
  const stick_ref = useRef(true);
  const abort_ref = useRef<AbortController | null>(null);
  const timer_ref = useRef(0);
  const next_id_ref = useRef(1);
  const streaming = messages.some((item) => item.state === "streaming");
  const last_done_bot_id = messages.reduce<number | null>((found, item) => (
    item.role === "assistant" && item.state === "done" ? item.id : found
  ), null);
  const draft = chat_draft.value;
  const doc = doc_of_state();
  const total_char = doc ? doc.digest.char : size.value.char;

  useEffect(() => () => {
    window.clearInterval(timer_ref.current);
    abort_ref.current?.abort();
  }, []);

  useEffect(() => {
    const element = messages_ref.current;
    if (element && stick_ref.current) {
      element.scrollTop = element.scrollHeight;
    }
  }, [messages]);

  useEffect(() => {
    const element = input_ref.current;
    if (!element) {
      return;
    }
    element.style.height = "auto";
    element.style.height = `${Math.min(COMPOSER_MAX_PX, Math.max(COMPOSER_MIN_PX, element.scrollHeight))}px`;
  }, [draft]);

  /**
   * 发送一个问题并把回答流式追加到最后一条助手消息
   *
   * 请求体里的 history 是此前全部已完成的消息，助手消息取 raw 原文，用户消息取气泡文本。
   * 回答到达前先插入用户消息与助手占位，文本、卡片、拒绝原因、联网资料与原始输出分别写入助手消息。
   * 展开请求的用户气泡显示「展开：label」，请求问题为 label，并附带 expand 字段。
   *
   * :param question_text: 用户输入的问题文本，首尾空白会被去掉。
   * :param expand: 可选的展开请求，含原问题、搜索词与方向按钮文字。
   * :return: 回答流结束、用户停止或请求失败后返回 None。
   */
  async function send(question_text: string, expand?: { origin: string; query: string; label: string }): Promise<void> {
    const question = question_text.trim();
    const current_graph = graph.value;
    if (streaming || current_graph === null || question === "") {
      return;
    }
    const history_turns: ChatTurn[] = messages
      .filter((item) => item.state === "done")
      .map((item) => ({ role: item.role, content: item.role === "assistant" ? item.raw : item.content }));
    const bot_id = next_id_ref.current + 1;
    const user_message: ChatMessage = {
      id: next_id_ref.current,
      role: "user",
      content: expand ? `展开：${expand.label}` : question,
      state: "done",
      elapsed_ms: 0,
      error: "",
      parts: [],
      raw: "",
      web: [],
    };
    const bot_message: ChatMessage = {
      id: bot_id,
      role: "assistant",
      content: "",
      state: "streaming",
      elapsed_ms: 0,
      error: "",
      parts: [],
      raw: "",
      web: [],
    };
    next_id_ref.current = bot_id + 1;
    set_messages((previous) => [...previous, user_message, bot_message]);
    chat_draft.value = "";
    notice.value = "";
    stick_ref.current = true;
    const started_at = performance.now();
    const controller = new AbortController();
    abort_ref.current = controller;
    window.clearInterval(timer_ref.current);
    timer_ref.current = window.setInterval(() => {
      const elapsed_ms = performance.now() - started_at;
      set_messages((previous) => previous.map((item) => item.id === bot_id ? { ...item, elapsed_ms } : item));
    }, ELAPSED_TICK_MS);
    let final_state: ChatMessageState = "done";
    let failure = "";
    try {
      const body: ChatBody = {
        generation: current_graph.generation,
        selection: selection.value,
        question: expand ? expand.label : question,
        history: history_turns,
      };
      if (expand) {
        body.expand = { origin: expand.origin, query: expand.query };
      }
      const response = await api.value.chat(body, controller.signal);
      await read_answer_stream(response, {
        text(delta) {
          set_messages((previous) => previous.map((item) => {
            if (item.id !== bot_id) {
              return item;
            }
            const parts = [...item.parts];
            const last = parts.at(-1);
            if (last && last.type === "text") {
              parts[parts.length - 1] = { type: "text", text: last.text + delta };
            } else {
              parts.push({ type: "text", text: delta });
            }
            return { ...item, content: item.content + delta, parts };
          }));
        },
        card(surfaceId, card) {
          set_messages((previous) => previous.map((item) => item.id === bot_id
            ? { ...item, parts: [...item.parts, { type: "card", surfaceId, card }] }
            : item));
        },
        reject(reason) {
          set_messages((previous) => previous.map((item) => item.id === bot_id
            ? { ...item, parts: [...item.parts, { type: "reject", reason }] }
            : item));
        },
        web(sources) {
          set_messages((previous) => previous.map((item) => item.id === bot_id ? { ...item, web: sources } : item));
        },
        raw(text) {
          set_messages((previous) => previous.map((item) => item.id === bot_id ? { ...item, raw: text } : item));
        },
      });
    } catch (cause: unknown) {
      if (controller.signal.aborted) {
        final_state = "stopped";
      } else {
        final_state = "error";
        failure = cause instanceof Error ? cause.message : String(cause);
      }
    } finally {
      window.clearInterval(timer_ref.current);
      const elapsed_ms = performance.now() - started_at;
      set_messages((previous) => previous.map((item) => item.id === bot_id ? { ...item, state: final_state, elapsed_ms, error: failure } : item));
    }
  }

  /**
   * 发送一次展开分析请求
   *
   * :param origin: 触发展开方向卡的原问题。
   * :param option: 用户选择的展开方向，label 用于用户气泡与请求问题，query 用于联网搜索。
   * :return: 无返回值。
   */
  function expand(origin: string, option: { label: string; query: string }): void {
    void send(option.label, { origin, query: option.query, label: option.label });
  }

  function stop(): void {
    abort_ref.current?.abort();
  }

  function clear_messages(): void {
    set_messages([]);
    stick_ref.current = true;
    set_show_back(false);
  }

  function scroll_to_bottom(): void {
    const element = messages_ref.current;
    if (element) {
      element.scrollTop = element.scrollHeight;
    }
    stick_ref.current = true;
    set_show_back(false);
  }

  function on_messages_scroll(): void {
    const element = messages_ref.current;
    if (!element) {
      return;
    }
    const gap = element.scrollHeight - element.scrollTop - element.clientHeight;
    stick_ref.current = gap < STICK_GAP_PX;
    set_show_back(gap >= STICK_GAP_PX);
  }

  function on_message_click(event: MouseEvent): void {
    const hit = event.target instanceof Element ? event.target.closest("[data-node]") : null;
    const id = hit?.getAttribute("data-node");
    if (id) {
      open_clue(id as NodeId);
    }
  }

  function on_input_keydown(event: KeyboardEvent): void {
    if (event.key !== "Enter" || event.shiftKey) {
      return;
    }
    // 先阻止默认换行，再判断输入法组合，组合期间的回车只确认候选词
    event.preventDefault();
    if (event.isComposing || event.keyCode === 229) {
      return;
    }
    form_ref.current?.requestSubmit();
  }

  return (
    <>
      <section class="chat-card" aria-label="对话">
        <header class="chat-head">
          <strong>对话</strong>
          <span class="chat-summary">{format_char(total_char)}</span>
          <div class="font-size" role="group" aria-label="对话字体大小">
            {FONT_SIZE_OPTIONS.map((option) => (
              <button
                type="button"
                key={option.value}
                data-size={option.value}
                aria-label={option.name}
                aria-pressed={font_size.value === option.value}
                onClick={() => set_font_size(option.value)}
              >{option.label}</button>
            ))}
          </div>
          <button type="button" class="text-button" disabled={streaming || messages.length === 0} onClick={clear_messages}>清空</button>
        </header>
        <div class="messages-wrap">
          <div
            class="messages"
            ref={messages_ref}
            role="log"
            aria-live="polite"
            aria-relevant="additions"
            data-size={font_size.value}
            onScroll={on_messages_scroll}
            onClick={on_message_click}
          >
            {messages.length === 0 ? <ChatEmptyState on_ask={(question) => { void send(question); }} /> : null}
            {messages.map((item, index) => (
              <ChatMessageView
                key={item.id}
                message={item}
                active={item.id === last_done_bot_id}
                origin={item.role === "assistant" ? origin_of(messages, index) : ""}
                on_follow_up={(question) => { void send(question); }}
                on_expand={expand}
              />
            ))}
            {notice.value ? <p class="chat-notice">{notice.value}</p> : null}
          </div>
          <button type="button" class="back-bottom" hidden={!show_back} aria-label="回到底部" onClick={scroll_to_bottom}>
            <span aria-hidden="true">↓</span>
          </button>
        </div>
        <ContextBar open={context_open} on_toggle={() => set_context_open(!context_open)} />
        <form
          class="composer"
          ref={form_ref}
          aria-busy={streaming}
          onSubmit={(event) => {
            event.preventDefault();
            void send(draft);
          }}
        >
          <textarea
            id="chat-input"
            ref={input_ref}
            aria-label="提问内容"
            rows={1}
            readOnly={streaming}
            value={draft}
            placeholder="输入问题，回车发送，Shift 加回车换行"
            onInput={(event) => { chat_draft.value = event.currentTarget.value; }}
            onKeyDown={on_input_keydown}
          />
          {streaming ? (
            <button type="button" class="send stop" aria-label="停止生成" onClick={stop}><span class="stop-mark" aria-hidden="true" /></button>
          ) : (
            <button type="submit" class="send" aria-label="发送问题" disabled={draft.trim() === ""}><span class="send-mark" aria-hidden="true" /></button>
          )}
        </form>
      </section>
      <ContextPopover open={context_open} on_close={() => set_context_open(false)} />
    </>
  );
}

/**
 * 渲染顶栏
 *
 * 左区是品牌名与自选胶囊，中区是视图分段控件，右区是数据状态、自选管理与高级设置入口。
 * 添加模式支持搜索与批量追加，编辑模式预填整个清单并允许替换或清空。
 *
 * :return: 顶栏与自选管理浮层节点。
 */
export function TopBar() {
  const [query, set_query] = useState("");
  const [batch, set_batch] = useState("");
  const [found, set_found] = useState<Stock[]>([]);
  const batch_ref = useRef<HTMLTextAreaElement>(null);
  const current = selection.value;
  const current_capture = capture.value;
  const current_status = status.value;
  const current_view = view.value;
  const watch_is_open = watch_open.value;
  const edit_mode = watch_mode.value === "edit";
  const ref = use_popover_layer(watch_is_open, () => { watch_open.value = false; });

  useLayoutEffect(() => {
    if (!watch_is_open) {
      return;
    }
    if (!edit_mode) {
      set_query("");
      set_found([]);
      set_batch("");
      return;
    }
    set_batch(current.watch.join("\n"));
    batch_ref.current?.focus();
    window.requestAnimationFrame(() => batch_ref.current?.focus());
  }, [watch_is_open, edit_mode]);

  async function search(value: string): Promise<void> {
    set_query(value);
    const keyword = value.trim();
    if (keyword === "") {
      set_found([]);
      return;
    }
    set_found((await api.value.searchStock(keyword)).slice(0, WATCH_SUGGEST_LIMIT));
  }

  function on_search_input(value: string): void {
    void search(value).catch((cause: unknown) => {
      errorText.value = cause instanceof Error ? cause.message : String(cause);
    });
  }

  function reset_form(): void {
    set_query("");
    set_batch("");
    set_found([]);
    watch_open.value = false;
  }

  function show_add_form(): void {
    set_query("");
    set_found([]);
    set_batch("");
    open_watch("add");
  }

  /**
   * 更新自选并显示加载提示，捕获数据更新后清除提示
   *
   * :param watch: 新的自选清单。
   * :param message: 加载期间显示的提示文本。
   * :return: 无返回值。
   */
  function apply_watch(watch: string[], message: string): void {
    notice.value = message;
    void setWatch(watch).then((applied) => {
      if (applied && notice.value === message) {
        notice.value = "";
      }
    });
  }

  function add_tokens(tokens: string[]): void {
    const next = tokens.filter((token) => !current.watch.includes(token));
    if (next.length > 0) {
      apply_watch([...current.watch, ...next], `已添加 ${next.length} 只，正在加载数据…`);
    }
    reset_form();
  }

  function add_batch(): void {
    const codes = extractStockCodes(batch);
    if (codes.length > 0) {
      add_tokens(codes);
      return;
    }
    const keyword = batch.trim();
    if (keyword !== "") {
      add_tokens([keyword]);
    }
  }

  function save_batch(): void {
    const codes = extractStockCodes(batch);
    const keyword = batch.trim();
    const next = codes.length > 0 ? codes : keyword === "" ? [] : [keyword];
    if (next.length === 0) {
      notice.value = "已清空自选";
      void setWatch(next);
    } else {
      apply_watch(next, `已更新自选，共 ${next.length} 项，正在加载数据…`);
    }
    reset_form();
  }

  return (
    <>
      <header class="topbar">
        <div class="topbar-left">
          <strong class="brand">持仓线索墙</strong>
          <div class="watch-chips" aria-label="当前自选">
            {current.watch.length === 0 ? <span class="chip-empty">点击添加自选股</span> : null}
            {current.watch.map((item) => {
              const holding = current_capture.holding.find((row) => row.input === item);
              const quote = holding?.stock ? quoteByCode.value.get(holding.stock.code) : undefined;
              const change = quote?.changePct ?? null;
              return (
                <button
                  type="button"
                  class="chip"
                  key={item}
                  aria-label={`移出 ${holding?.stock?.name ?? item}`}
                  onClick={() => setWatch(current.watch.filter((watch) => watch !== item))}
                >
                  <span>{holding?.stock?.name ?? item}</span>
                  {change === null ? null : <span class={change >= 0 ? "num up" : "num down"}>{format_percent(change)}</span>}
                  <span aria-hidden="true">×</span>
                </button>
              );
            })}
          </div>
        </div>
        <div class="view-switch" role="group" aria-label="切换视图">
          <button type="button" data-view="chat" aria-pressed={current_view === "chat"} onClick={() => request_view("chat")}>对话</button>
          <button type="button" data-view="wall" aria-pressed={current_view === "wall"} onClick={() => request_view("wall")}>线索墙</button>
        </div>
        <div class="topbar-right">
          <span class={current_status?.stale ? "status-dot stale" : "status-dot"} aria-hidden="true" />
          <span class="status-text">{current_status?.stale ? "数据陈旧" : `版本 ${current_status?.latestGeneration ?? "准备中"}`}</span>
          {current_status?.stale ? <button type="button" class="text-button" onClick={refresh_data}>刷新</button> : null}
          <button
            type="button"
            class="text-button"
            aria-expanded={watch_is_open && !edit_mode}
            aria-controls="watch-popover"
            onClick={() => {
              if (watch_is_open && !edit_mode) {
                watch_open.value = false;
                return;
              }
              show_add_form();
            }}
          >添加自选</button>
          {current.watch.length > 0 ? (
            <button
              type="button"
              class="text-button"
              aria-expanded={watch_is_open && edit_mode}
              aria-controls="watch-popover"
              onClick={() => {
                if (watch_is_open && edit_mode) {
                  watch_open.value = false;
                  return;
                }
                open_watch("edit");
              }}
            >编辑自选</button>
          ) : null}
          <button type="button" class="icon-button" aria-label="高级设置" onClick={() => openPanel("advanced")}>
            <span aria-hidden="true">⚙</span>
          </button>
        </div>
      </header>
      <section
        id="watch-popover"
        class={watch_is_open ? "watch-popover layer layer-open" : "watch-popover layer"}
        ref={ref}
        {...layer_attrs(watch_is_open)}
        aria-label={edit_mode ? "编辑自选股票" : "添加自选股票"}
      >
        {!edit_mode ? (
          <>
            <label class="search-box">
              <span class="search-mark" aria-hidden="true">⌕</span>
              <input
                type="search"
                aria-label="搜索股票"
                value={query}
                placeholder="输入代码或名称"
                onInput={(event) => on_search_input(event.currentTarget.value)}
              />
            </label>
            {found.length > 0 ? (
              <ul class="suggest">
                {found.map((item) => (
                  <li key={item.code}>
                    <button type="button" onClick={() => add_tokens([item.code])}>
                      <span>{item.name}</span>
                      <code>{item.code}</code>
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
          </>
        ) : null}
        <form
          class="watch-batch"
          onSubmit={(event) => {
            event.preventDefault();
            if (edit_mode) {
              save_batch();
              return;
            }
            add_batch();
          }}
        >
          <label for="watch-batch-input">{edit_mode ? "编辑自选列表" : "批量添加股票"}</label>
          <textarea
            id="watch-batch-input"
            name="watchlist"
            ref={batch_ref}
            aria-describedby="watch-batch-help"
            rows={3}
            value={batch}
            placeholder={"粘贴股票列表，自动提取 6 位代码\n例如：688981.SH、300750.SZ"}
            onInput={(event) => set_batch(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                event.preventDefault();
                if (event.isComposing || event.keyCode === 229) {
                  return;
                }
                event.currentTarget.form?.requestSubmit();
              }
            }}
          />
          <div class="watch-actions">
            <span id="watch-batch-help" class="watch-hint">{edit_mode ? "保存后替换整个自选清单，留空可清空" : "粘贴文本，自动提取代码"}</span>
            <button type="submit" class="button primary">{edit_mode ? "保存自选" : "确认添加"}</button>
          </div>
        </form>
      </section>
    </>
  );
}

/**
 * 渲染线索目录
 *
 * 线索墙左侧与高级设置的节点目录共用这一份数据。每行一条线索条，点击类型名展开该类线索，
 * 开关控制整类或单条线索的亮灭。capture 仍在加载时，股票与事件类型下显示占位行。
 *
 * :return: 线索目录节点。
 */
export function Legend() {
  const current = merged.value;
  const nodes = current?.node ?? [];
  const loading = capture.value.loading === true;
  const counts = new Map<NodeKind, { lit: number; total: number }>();
  const directory = new Map<NodeKind, GraphNode[]>();
  for (const item of nodes) {
    const row = counts.get(item.body.kind) ?? { lit: 0, total: 0 };
    row.total += 1;
    if (lit.value.has(item.id)) {
      row.lit += 1;
    }
    counts.set(item.body.kind, row);
    const kind_node = directory.get(item.body.kind) ?? [];
    kind_node.push(item);
    directory.set(item.body.kind, kind_node);
  }
  const [open_kind, set_open_kind] = useState<NodeKind | null>(null);
  return (
    <div class="clue-directory">
      <div class="directory-top">
        <span>总字数 {format_char(size.value.char)}</span>
        <button type="button" class="text-button" onClick={() => reset_selection()}>恢复默认点亮</button>
      </div>
      <ul class="kind-rows">
        {KIND_LIST.map((kind) => {
          const row = counts.get(kind) ?? { lit: 0, total: 0 };
          const kind_node = directory.get(kind) ?? [];
          const expanded = open_kind === kind;
          const placeholder = loading && (kind === "stock" || kind === "event");
          return (
            <li key={kind}>
              <div class="row">
                <i class="dot" data-kind={kind} />
                <button
                  type="button"
                  class="row-title"
                  aria-expanded={expanded}
                  aria-controls={`directory-${kind}`}
                  onClick={() => set_open_kind(expanded ? null : kind)}
                >{NODE_KIND[kind].label}</button>
                <span class="row-metric">{row.lit} / {row.total}</span>
                <input
                  type="checkbox"
                  class="switch"
                  checked={row.total > 0 && row.lit === row.total}
                  disabled={row.total === 0}
                  aria-label={`点亮全部${NODE_KIND[kind].label}`}
                  onChange={(event) => set_kind_lit(kind, event.currentTarget.checked)}
                />
              </div>
              <ul class="directory-list" id={`directory-${kind}`} hidden={!expanded}>
                {kind_node.map((item) => {
                  const on = lit.value.has(item.id);
                  return (
                    <li class="row" key={item.id}>
                      <i class="dot" data-kind={item.body.kind} data-off={on ? undefined : ""} />
                      <button type="button" class="row-title" onClick={() => open_clue(item.id)}>{item.label}</button>
                      <span class="row-metric" />
                      <input
                        type="checkbox"
                        class="switch"
                        checked={on}
                        aria-label={`点亮 ${item.label}`}
                        onChange={() => toggleNode(item.id)}
                      />
                    </li>
                  );
                })}
                {placeholder ? <li class="row directory-placeholder">数据加载中…</li> : null}
                {kind_node.length === 0 && !placeholder ? <li class="row directory-placeholder">暂无线索</li> : null}
              </ul>
            </li>
          );
        })}
      </ul>
      <label class="hide-toggle">
        <input type="checkbox" checked={hideUnlit.value} onChange={() => { hideUnlit.value = !hideUnlit.value; }} />
        隐藏灰色线索
      </label>
    </div>
  );
}

/**
 * 渲染线索墙视图的浮层控件
 *
 * 左上角是三档信息密度切换，顶部中央是进入线索墙后的提示，提示四秒后淡出且不拦截点击。
 *
 * :return: 密度切换与提示节点。
 */
export function WallControls() {
  const [hint_visible, set_hint_visible] = useState(true);
  useEffect(() => {
    const timer = window.setTimeout(() => set_hint_visible(false), WALL_HINT_MS);
    return () => window.clearTimeout(timer);
  }, []);
  return (
    <>
      <div class="density-switch" role="group" aria-label="信息密度">
        {DENSITY_OPTIONS.map((option) => (
          <button
            type="button"
            key={option.value}
            aria-pressed={density.value === option.value}
            onClick={() => set_density(option.value)}
          >{option.label}</button>
        ))}
      </div>
      <p class={hint_visible ? "wall-hint" : "wall-hint faded"}>线索墙为证据层，按 Esc 返回对话</p>
    </>
  );
}

/**
 * 渲染线索悬停卡
 *
 * 悬停卡是线索卡的窄版，跟随光标并自动避让视口边缘：右边界不足时翻到光标左侧，下边界不足时翻到上方。
 *
 * :return: 悬停卡节点，没有悬停目标时为 null。
 */
export function NodeHoverCard() {
  const current = hover.value;
  const node = current ? merged.value?.node.find((item) => item.id === current.id) : null;
  if (!current || !node) {
    return null;
  }
  const width = Math.min(HOVER_CARD_WIDTH, window.innerWidth - 24);
  const fits_right = current.x + 18 + width <= window.innerWidth - 12;
  const left = fits_right ? current.x + 18 : Math.max(12, current.x - 18 - width);
  const fits_bottom = current.y - 40 + HOVER_CARD_HEIGHT <= window.innerHeight - 12;
  const top = fits_bottom ? Math.max(12, current.y - 40) : Math.max(12, current.y - HOVER_CARD_HEIGHT);
  return (
    <aside class="hover-card" style={{ left: `${left}px`, top: `${top}px`, width: `${width}px` }}>
      <header class="adv-head">
        <i class="dot" data-kind={node.body.kind} />
        <strong>{NODE_KIND[node.body.kind].label}</strong>
        <button type="button" class="text-button" onClick={() => { hover.value = null; }}>关闭</button>
      </header>
      <div class="hover-body">
        <h3>{node.label}</h3>
        <p class="node-id"><code>{node.id}</code></p>
        <pre>{body_text(node)}</pre>
      </div>
      <footer>
        <button type="button" class="button" onClick={() => { hover.value = null; openTarget({ kind: "node", id: node.id }); }}>打开详情</button>
        <button type="button" class="button" onClick={() => { hover.value = null; toggleNode(node.id); }}>{lit.value.has(node.id) ? "熄灭" : "点亮"}</button>
      </footer>
    </aside>
  );
}

/**
 * 把节点正文转换为详情抽屉与悬停卡的可读文本
 *
 * 市场、行业、排行和事件直接读取节点已有字段。指数详情可以传入按需加载的日 K。
 *
 * :param node: 当前线索墙节点。
 * :param index_candle: 指数详情按需加载的日 K；未传入时读取节点快照。
 * :return: 保留字段标签与换行的纯文本，无正文字段时返回节点标题。
 */
function body_text(node: GraphNode, index_candle?: Candle[]): string {
  const body = node.body;
  if (body.kind === "news") {
    return [
      `${body.source} · ${body.publishedAt} · 评分 ${format_number(body.score)} 分`,
      body.summary,
      body.reason,
      body.evidence === "" ? "" : `语料：${body.evidence}`,
    ].filter((line) => line !== "").join("\n");
  }
  if (body.kind === "sector") {
    return [body.description, body.quote].filter((line) => line !== "").join("\n");
  }
  if (body.kind === "stock") {
    const lines: string[] = [];
    if (body.quote && !body.quote.missing) {
      const quote = body.quote;
      lines.push(
        `最新价 ${format_number(quote.price)} 元，涨跌幅 ${format_percent(quote.changePct)}，截至 ${quote.asOf}。`,
        [
          quote.amplitude === null ? null : `振幅 ${format_percent(quote.amplitude)}`,
          quote.turnoverRate === null ? null : `换手率 ${format_percent(quote.turnoverRate)}`,
          quote.volumeRatio === null ? null : `量比 ${format_number(quote.volumeRatio)}`,
          quote.marketCap === null ? null : `市值 ${format_amount(quote.marketCap)}`,
          quote.peTtm === null ? null : `PE(TTM) ${format_number(quote.peTtm)} 倍`,
          quote.change5 === null ? null : `5 日涨跌幅 ${format_percent(quote.change5)}`,
          quote.change20 === null ? null : `20 日涨跌幅 ${format_percent(quote.change20)}`,
          `ST ${quote.st ? "是" : "否"}`,
        ].filter((item) => item !== null).join("，") + "。",
      );
    }
    if (body.factor) {
      const factor = body.factor;
      lines.push(
        `技术因子截至 ${factor.asOf === "" ? "未知日期" : factor.asOf}。`,
        `MA20 ${format_number(factor.ma20)} 元，MA60 ${format_number(factor.ma60)} 元。`,
        `布林上轨 ${format_number(factor.bollUpper)} 元，中轨 ${format_number(factor.bollMid)} 元，下轨 ${format_number(factor.bollLower)} 元。`,
        `ATR ${format_number(factor.atr)} 元，RSI ${format_number(factor.rsi)}，KDJ ${format_number(factor.kdjK)} / ${format_number(factor.kdjD)} / ${format_number(factor.kdjJ)}。${factor.pattern ? `形态 ${factor.pattern}。` : ""}`,
      );
    }
    if (body.flow?.minute) {
      const minute = body.flow.minute;
      if (minute.source === "dailyClose") {
        lines.push(
          `当日分钟资金流尚未产生，以下为 ${minute.asOf} 日度收盘资金流。`,
          `净额 ${format_amount(minute.totalNet)}，分单档明细无数据。`,
        );
      } else {
        lines.push(
          `日内资金流 ${minute.minute}`,
          `主力净流入 ${format_amount(minute.mainNet)}，超大单 ${format_amount(minute.xlargeNet)}，大单 ${format_amount(minute.largeNet)}。`,
          `中单 ${format_amount(minute.mediumNet)}，小单 ${format_amount(minute.smallNet)}，合计 ${format_amount(minute.totalNet)}。`,
        );
      }
    }
    if (body.flow && body.flow.daily.length > 0) {
      lines.push(
        `近 ${body.flow.daily.length} 个交易日资金流`,
        ...body.flow.daily.map((item) => `${item.date} 净额 ${format_amount(item.netAmount)}，流入 ${format_amount(item.inflow)}，流出 ${format_amount(item.outflow)}，成交额 ${format_amount(item.turnoverAmount)}，涨跌幅 ${format_percent(item.changePct)}。`),
      );
    }
    return lines.length > 0 ? lines.join("\n") : node.label;
  }
  if (body.kind === "market") {
    const lines: string[] = [];
    if (body.snapshot) {
      lines.push(
        `市场快照 ${body.snapshot.asOf}`,
        `上涨 ${body.snapshot.up} 家，下跌 ${body.snapshot.down} 家，平盘 ${body.snapshot.flat} 家，成交额 ${body.snapshot.turnover}。`,
        `涨停 ${body.snapshot.limitUp} 家，跌停 ${body.snapshot.limitDown} 家，炸板 ${body.snapshot.limitBreak} 家。`,
      );
    }
    if (body.flow) {
      lines.push(
        `资金流 ${body.flow.asOf}`,
        `主力净流入 ${format_amount(body.flow.mainNet)}，超大单 ${format_amount(body.flow.xlargeNet)}，大单 ${format_amount(body.flow.largeNet)}。`,
        `中单 ${format_amount(body.flow.midNet)}，小单 ${format_amount(body.flow.smallNet)}，北向成交额 ${body.flow.northAmount ?? "—"}。`,
      );
    }
    const hot = "hotList" in body ? body.hotList ?? [] : body.hot;
    if (hot.length > 0) {
      lines.push("热榜", ...hot.map((item) => `${item.rank}. ${item.name} ${item.code} 热度 ${format_number(item.hot)} 涨跌幅 ${format_percent(item.changePct)}`));
    }
    if (body.analysis) {
      lines.push(
        `市场分析 ${body.analysis.asOf}`,
        body.analysis.state,
        body.analysis.rotation,
        body.analysis.emotion,
        body.analysis.industryStrength,
        body.analysis.industryQuadrant,
        body.analysis.limitTheme,
        body.analysis.review,
      );
    } else if ("emotion" in body && body.emotion) {
      lines.push(body.emotion);
    }
    return lines.length > 0 ? lines.join("\n") : node.label;
  }
  if (body.kind === "unlock") {
    return body.text;
  }
  if (body.kind === "index") {
    if ("point" in body) {
      const point = body.point;
      return point
        ? `${body.name} ${body.code}\n${format_number(point.close)} 点 ${point.closed ? "收盘点位" : "最新点位"}，涨跌幅 ${format_percent(point.changePct)}，截至 ${point.asOf}。`
        : `${body.name} ${body.code}\n暂无指数点位。`;
    }
    const recent = (index_candle ?? body.candles).slice(-5);
    if (recent.length === 0) {
      return `${body.name} ${body.code}\n暂无指数日 K。`;
    }
    return [
      `${body.name} ${body.code}`,
      ...recent.map((row) => `${row.time} 收盘 ${format_number(row.close)} 元，涨跌幅 ${format_percent(row.changePct)}，成交额 ${format_amount(row.amount)}。`),
    ].join("\n");
  }
  if (body.kind === "sw") {
    return `${body.code}（${body.level} 级）\n${body.metric || "暂无申万指标。"}`;
  }
  if (body.kind === "rank") {
    const group = "members" in body ? {
      gain: body.members.filter((item) => item.changePct !== null).sort((left, right) => right.changePct! - left.changePct!).slice(0, 5),
      loss: body.members.filter((item) => item.changePct !== null).sort((left, right) => left.changePct! - right.changePct!).slice(0, 5),
      amount: body.members.filter((item) => item.amount !== null).sort((left, right) => right.amount! - left.amount!).slice(0, 5),
    } : {
      gain: body.gain.slice(0, 5),
      loss: body.loss.slice(0, 5),
      amount: body.amount.slice(0, 5),
    };
    const change = (item: typeof group.gain[number]): string => `${item.name} ${format_percent(item.changePct)}`;
    const amount = (item: typeof group.amount[number]): string => `${item.name} ${format_amount(item.amount)}`;
    return [
      `涨幅前 5：${group.gain.map(change).join("、") || "暂无"}`,
      `跌幅前 5：${group.loss.map(change).join("、") || "暂无"}`,
      `成交额前 5：${group.amount.map(amount).join("、") || "暂无"}`,
    ].join("\n");
  }
  if (body.kind === "event") {
    const lines = (body.unlock ?? []).map((item) => `解禁 ${item.date}，市值 ${format_amount(item.marketCap)}，比例 ${format_percent(item.ratio === null ? null : item.ratio * 100)}。`);
    if (body.comment) {
      const parts = [
        body.comment.score === null ? null : `评分 ${format_number(body.comment.score)} 分`,
        body.comment.focus === null ? null : `关注 ${format_number(body.comment.focus)} 分`,
        body.comment.desire === null ? null : `意愿 ${format_number(body.comment.desire)} 分`,
        body.comment.org === null ? null : `机构参与度 ${format_number(body.comment.org)}`,
      ].filter((item) => item !== null);
      if (parts.length > 0) {
        lines.push(`千股千评（截至 ${body.comment.asOf === "" ? "未知日期" : body.comment.asOf}）：${parts.join("，")}。`);
      }
    }
    if (body.limitBrief) {
      lines.push(`涨停简报：${body.limitBrief}`);
    }
    if (body.limitAttribution) {
      lines.push(`涨停归因：${body.limitAttribution}`);
    }
    if (body.unavailable && body.unavailable.length > 0) {
      lines.push(`以下数据本次未能取得：${body.unavailable.join("；")}。`);
    }
    return lines.length > 0 ? lines.join("\n") : node.label;
  }
  if (body.kind === "valuation") {
    const v = body.valuation;
    if (v === null) {
      return "暂无估值数据。";
    }
    const ratio = [
      v.peTtm === null ? null : `PE(TTM) ${format_number(v.peTtm)} 倍`,
      v.peLyr === null ? null : `PE(LYR) ${format_number(v.peLyr)} 倍`,
      v.pbMrq === null ? null : `PB(MRQ) ${format_number(v.pbMrq)} 倍`,
      v.pcfTtm === null ? null : `市现率(TTM) ${format_number(v.pcfTtm)} 倍`,
      v.psTtm === null ? null : `市销率(TTM) ${format_number(v.psTtm)} 倍`,
      v.peg === null ? null : `PEG ${format_number(v.peg)}`,
    ].filter((item) => item !== null);
    const size = [
      v.totalMarketCap === null ? null : `总市值 ${format_amount(v.totalMarketCap)}`,
      v.floatMarketCap === null ? null : `流通市值 ${format_amount(v.floatMarketCap)}`,
      v.totalShares === null ? null : `总股本 ${format_shares(v.totalShares)}`,
      v.floatShares === null ? null : `流通股本 ${format_shares(v.floatShares)}`,
    ].filter((item) => item !== null);
    const price = [
      v.close === null ? null : `收盘价 ${format_number(v.close)} 元`,
      v.changePct === null ? null : `涨跌幅 ${format_percent(v.changePct)}`,
    ].filter((item) => item !== null);
    return [
      `截至 ${v.asOf}`,
      ratio.join("，"),
      size.join("，"),
      price.join("，"),
    ].filter((line) => line !== "").join("\n");
  }
  if (body.kind === "analysis") {
    return body.markdown;
  }
  return node.label;
}

/**
 * 渲染线索详情抽屉
 *
 * 抽屉宽 380px，右侧滑入，标题栏吸顶。个股抽屉包含名称与代码、最新价与涨跌幅、四项指标格、日 K 图，
 * 底部是「就此提问」与加入或排除上下文按钮。
 *
 * :return: 详情抽屉节点。
 */
export function Detail() {
  const current = target.value;
  const graph_now = merged.value;
  const [stock, set_stock] = useState<StockDetail | null>(null);
  const [index_candle, set_index_candle] = useState<Candle[] | null>(null);
  const node = current?.kind === "node" ? graph_now?.node.find((item) => item.id === current.id) ?? null : null;
  const edge = current?.kind === "edge" ? graph_now?.edge.find((item) => item.id === current.id) : null;
  const open = panelOpen.value.detail && current !== null;
  const ref = use_popover_layer(open, () => closePanel("detail"));
  const stock_body = node !== null && node.body.kind === "stock" ? node.body : null;
  const index_body = node !== null && node.body.kind === "index" && "candles" in node.body ? node.body : null;
  const quote = stock_body ? quoteByCode.value.get(stock_body.code) : undefined;
  const price = quote?.close ?? stock_body?.quote?.price ?? null;
  const change = quote?.changePct ?? stock_body?.quote?.changePct ?? null;
  const turnover = stock_body?.quote?.turnoverRate ?? null;
  const reasons = node ? lit.value.get(node.id) ?? [] : [];

  useEffect(() => {
    if (node?.body.kind !== "stock" || !graph.value) {
      set_stock(null);
      return;
    }
    const generation = graph.value.generation;
    void api.value.stock(node.body.code, generation).then(set_stock).catch((cause: unknown) => {
      errorText.value = cause instanceof Error ? cause.message : String(cause);
    });
  }, [node?.id]);

  useEffect(() => {
    if (index_body === null || !graph.value) {
      set_index_candle(null);
      return;
    }
    let active = true;
    const generation = graph.value.generation;
    set_index_candle(null);
    void api.value.indexCandle(index_body.code, generation).then((rows) => {
      if (active) {
        set_index_candle(rows);
      }
    }).catch((cause: unknown) => {
      if (active) {
        errorText.value = cause instanceof Error ? cause.message : String(cause);
      }
    });
    return () => {
      active = false;
    };
  }, [node?.id, graph.value?.generation]);

  return (
    <aside
      id="detail"
      class={open ? "drawer layer layer-open" : "drawer layer"}
      ref={ref}
      {...layer_attrs(open)}
      aria-label="线索详情"
    >
      <header class="adv-head">
        <button type="button" class="button" disabled={history.value.length === 0} onClick={() => backTarget()}>返回</button>
        <span class="drawer-kind">{node ? NODE_KIND[node.body.kind].label : edge ? EDGE_KIND[edge.kind].label : ""}</span>
        <button type="button" class="button detail-close" aria-label="关闭详情" onClick={() => closePanel("detail")}>关闭</button>
      </header>
      {node ? (
        <div class="drawer-body">
          <h2>{node.label}</h2>
          <p class="node-id">编号：<code>{node.id}</code></p>
          <p class="reason">{reasons.map((item) => item.kind === "capture" ? `自选捕获 ${item.stock}` : item.kind).join("、") || "未点亮"}</p>
          {stock_body ? (
            <>
              <p class="stock-line">
                <span>{stock_body.name}</span>
                <code>{stock_body.code}</code>
                <span class="stock-price">{price === null ? "—" : `${format_number(price)} 元`}</span>
                <span class={change === null || change >= 0 ? "num up" : "num down"}>{format_percent(change)}</span>
              </p>
              <div class="metric-grid">
                <div class="metric-cell"><span>MA20</span><b>{stock_body.factor?.ma20 === null || stock_body.factor?.ma20 === undefined ? "—" : `${format_number(stock_body.factor.ma20)} 元`}</b></div>
                <div class="metric-cell"><span>MA60</span><b>{stock_body.factor?.ma60 === null || stock_body.factor?.ma60 === undefined ? "—" : `${format_number(stock_body.factor.ma60)} 元`}</b></div>
                <div class="metric-cell"><span>PE</span><b>{stock_body.quote?.peTtm === null || stock_body.quote?.peTtm === undefined ? "—" : `${format_number(stock_body.quote.peTtm)} 倍`}</b></div>
                <div class="metric-cell"><span>换手率</span><b>{turnover === null ? "—" : `${turnover.toFixed(2)}%`}</b></div>
              </div>
            </>
          ) : null}
          <pre class="drawer-text">{body_text(node, index_candle ?? undefined)}</pre>
          {stock ? <CandleChart candle={stock.candle} /> : null}
          {index_body ? <CandleChart candle={index_candle ?? index_body.candles} /> : null}
          {stock_body ? <p class="reason">申万：{stock?.swPath.map((item) => item.name).join(" › ") ?? "加载中…"}</p> : null}
          <div class="drawer-actions">
            <button
              type="button"
              class="button primary"
              onClick={() => ask_about(node.id, stock_body ? `${stock_body.name}现在的技术位置怎么样？` : `${node.label}对持仓有什么影响？`)}
            >就此提问</button>
            {lit.value.has(node.id) ? (
              <button type="button" class="button" onClick={() => excludeNode(node.id)}>排除出上下文</button>
            ) : (
              <button type="button" class="button" onClick={() => includeNode(node.id)}>加入上下文</button>
            )}
          </div>
        </div>
      ) : null}
      {edge ? (
        <div class="drawer-body">
          <h2>{EDGE_KIND[edge.kind].label}</h2>
          <p class="node-id">关系编号：<code>{edge.id}</code></p>
          <div class="drawer-actions">
            <button type="button" class="button" onClick={() => openTarget({ kind: "node", id: edge.source })}>{edge.source}</button>
            <button type="button" class="button" onClick={() => openTarget({ kind: "node", id: edge.target })}>{edge.target}</button>
          </div>
          {edge.note.kind === "snippet" ? <p class="drawer-text">{edge.note.text.slice(0, edge.note.start)}<mark>{edge.note.text.slice(edge.note.start, edge.note.end)}</mark>{edge.note.text.slice(edge.note.end)}</p> : null}
          {edge.note.kind === "score" ? <p class="drawer-text">评分 {format_number(edge.note.score)} 分 {edge.note.reason}</p> : null}
        </div>
      ) : null}
    </aside>
  );
}

/**
 * 渲染高级设置抽屉
 *
 * 抽屉宽 340px，右侧滑入，三节用原生 details 折叠且互不排斥。抽屉是非模态的，
 * 调整点亮开关时可以同时观察线索墙的亮暗变化与字数变化。
 *
 * :return: 高级设置抽屉节点。
 */
export function Advanced() {
  const open = panelOpen.value.advanced;
  const current_status = status.value;
  const ref = use_popover_layer(open, () => closePanel("advanced"));
  return (
    <aside
      id="advanced"
      class={open ? "drawer layer layer-open" : "drawer layer"}
      ref={ref}
      {...layer_attrs(open)}
      aria-label="高级设置"
    >
      <header class="adv-head">
        <strong>高级设置</strong>
        <button type="button" class="button" aria-label="关闭高级设置" onClick={() => closePanel("advanced")}>关闭</button>
      </header>
      <details class="adv-section" open>
        <summary>节点目录</summary>
        <Legend />
      </details>
      <details class="adv-section">
        <summary>线索墙</summary>
        <button type="button" class="button" onClick={() => request_view("wall")}>查看线索墙</button>
      </details>
      <details class="adv-section">
        <summary>数据与刷新</summary>
        <dl class="adv-facts">
          <dt>快照版本</dt>
          <dd>{current_status?.latestGeneration ?? "准备中"}</dd>
          <dt>新鲜度</dt>
          <dd>{current_status?.stale ? "陈旧" : "新鲜"}</dd>
          <dt>生成时间</dt>
          <dd>{current_status?.generatedAt ?? "—"}</dd>
        </dl>
        <button type="button" class="button primary" onClick={refresh_data}>立即刷新</button>
      </details>
    </aside>
  );
}

/**
 * 渲染 agent 免交互读取的上下文 DOM 载体
 *
 * 固定 id 的 pre，文本即服务端 renderContext 的原文。独立于对话视图挂载，
 * data-status 如实标记获取状态，服务端自动裁剪后取值为 degraded。
 *
 * :return: 隐藏的上下文载体节点。
 */
export function AgentContextCarrier() {
  const state = CONTEXT_DOC.value;
  const doc = doc_of_state();
  const degraded = doc !== null && (doc.digest.degraded.batch > 0 || doc.digest.degraded.over);
  const carrier_status = state.phase === "ready" && degraded ? "degraded" : state.phase;
  return (
    <pre id={AGENT_CONTEXT_DOM_ID} class="agent-context-carrier" data-status={carrier_status}>
      {context_carrier_text(state)}
    </pre>
  );
}

/**
 * 渲染首屏等待页
 *
 * 线索墙尚未就绪时覆盖整个视口，连接失败时给出重新加载按钮。
 *
 * :return: 等待页节点，线索墙已就绪时为 null。
 */
export function LoadingPage() {
  if (graph.value) {
    return null;
  }
  const current = status.value;
  const phase = current?.running
    ? "服务器正在刷新数据，完成后自动进入。"
    : current?.error
      ? `刷新失败：${current.error}`
      : "服务器正在生成板块、新闻和语料摘要。准备好后会自动进入线索墙。";
  return (
    <div class="loading-page" role="status" aria-live="polite">
      <section class="loading-card">
        <div class="loading-dots" aria-hidden="true"><i /><i /><i /></div>
        <h1>正在准备线索墙</h1>
        <p>{phase}</p>
        {errorText.value ? (
          <>
            <p class="loading-error">连接失败：{errorText.value}，正在自动重试。</p>
            <button type="button" class="button" onClick={() => location.reload()}>重新加载</button>
          </>
        ) : null}
      </section>
    </div>
  );
}
