import { computed, effect, signal } from "@preact/signals";
import { capturedMap, contextSize, litOf, mergeCapture, selection_with_kind } from "../../shared/context.js";
import { DEFAULT_CONTENT, type ContextSelection, type ContextSize, type KnowledgeGraph, type LitReason, type NodeId, type NodeKind, type Quote } from "../../shared/model.js";
import { liveApi, type CaptureResponse, type ClientApi, type StatusBody } from "../api.js";
import { CONTEXT_DEBOUNCE_MS, context_doc_reduce, create_debounce, type ContextDocState } from "./context-doc.js";

const EMPTY_CAPTURE: CaptureResponse = { generation: 0, holding: [], node: [], edge: [], captured: [], quote: [] };
const VIEW_VALUES = ["chat", "wall"] as const;
const DENSITY_VALUES = ["overview", "standard", "detail"] as const;
const FONT_SIZE_VALUES = ["sm", "md", "lg"] as const;

export type View = typeof VIEW_VALUES[number];
export type Density = typeof DENSITY_VALUES[number];
export type FontSize = typeof FONT_SIZE_VALUES[number];

const SELECTABLE_KIND: NodeKind[] = [...DEFAULT_CONTENT, "unlock"];
export const DEFAULT_KIND: NodeKind[] = [...DEFAULT_CONTENT];

export const DENSITY_KIND: Record<Density, NodeKind[]> = {
  overview: ["market", "index", "sw", "sector", "stock"],
  standard: ["market", "unlock", "index", "sw", "sector", "stock", "analysis", "event", "valuation", "rank"],
  detail: SELECTABLE_KIND,
};

function readJson<T>(key: string, fallback: T): T {
  const raw = localStorage.getItem(key);
  if (!raw) {
    return fallback;
  }
  return JSON.parse(raw) as T;
}

/**
 * 读取本地选择并合并页面默认点亮类型
 *
 * 本地 kind 会去除非法值与重复值，再与 DEFAULT_KIND 合并。
 * exclude 原样保留，因此用户手动熄灭的现有节点仍然熄灭。
 *
 * :return: 可直接用于 litOf 的完整选择。
 */
function read_selection(): ContextSelection {
  const stored = readJson<Partial<ContextSelection>>("ftpa.selection", {});
  const stored_kind = (stored.kind ?? []).filter((item) => SELECTABLE_KIND.includes(item));
  return {
    watch: stored.watch ?? [],
    kind: [...new Set([...DEFAULT_KIND, ...stored_kind])],
    include: stored.include ?? [],
    exclude: stored.exclude ?? [],
    all: stored.all ?? false,
    section: stored.section ?? [],
  };
}

export const api = signal<ClientApi>(liveApi);
export const graph = signal<KnowledgeGraph | null>(null);
export const capture = signal<CaptureResponse>(EMPTY_CAPTURE);
export const selection = signal<ContextSelection>(read_selection());
export const status = signal<StatusBody | null>(null);
export const errorText = signal("");

function read_choice<T extends string>(key: string, values: readonly T[], fallback: T): T {
  const current = localStorage.getItem(key) as T | null;
  return current !== null && values.includes(current) ? current : fallback;
}

export const view = signal<View>(read_choice("ftpa.view", VIEW_VALUES, "chat"));
export const density = signal<Density>(read_choice("ftpa.density", DENSITY_VALUES, "standard"));
export const font_size = signal<FontSize>(read_choice("ftpa.fontSize", FONT_SIZE_VALUES, "md"));
export const chat_draft = signal("");
export const watch_open = signal(false);
export type WatchMode = "add" | "edit";
export const watch_mode = signal<WatchMode>("add");
export const pendingOpen = signal<NodeId | null>(null);

/**
 * 打开自选管理浮层并指定表单模式
 *
 * :param mode: add 表示搜索并追加自选，edit 表示替换整个自选清单。
 * :return: 无返回值。
 */
export function open_watch(mode: WatchMode): void {
  watch_mode.value = mode;
  watch_open.value = true;
}

export const merged = computed(() => {
  const current = graph.value;
  if (!current) {
    return null;
  }
  return mergeCapture(current, capture.value);
});

export const lit = computed(() => {
  const current = merged.value;
  if (!current) {
    return new Map<NodeId, LitReason[]>();
  }
  return litOf(current.node, capturedMap(capture.value), selection.value);
});

export const size = computed<ContextSize>(() => contextSize(merged.value?.node ?? [], lit.value));

export const quoteByCode = computed(() => {
  const map = new Map<string, Quote>();
  for (const item of capture.value.quote) {
    map.set(item.code, item);
  }
  return map;
});

export type Target = { kind: "node"; id: NodeId } | { kind: "edge"; id: string } | null;
export const target = signal<Target>(null);
export const history = signal<Target[]>([]);
export const hideUnlit = signal(false);
export const viewport = signal<"wide" | "narrow" | "narrowLandscape">("wide");
export type PanelKind = "advanced" | "detail";
export const panelOpen = signal<Record<PanelKind, boolean>>({ advanced: false, detail: false });
export const notice = signal("");
export const hover = signal<{ id: NodeId; x: number; y: number } | null>(null);
// 画布悬停焦点，节点与关系分开记录，供自定义图层淡化非邻居
export const wall_focus = signal<NodeId | null>(null);
export const wall_edge_focus = signal<string | null>(null);
// 当前 selection 对应的已渲染上下文文档，上下文状态栏、悬浮窗与 agent DOM 载体共用这一份数据
export const CONTEXT_DOC = signal<ContextDocState>({ phase: "idle" });

export function openPanel(kind: PanelKind): void {
  panelOpen.value = { ...panelOpen.value, [kind]: true };
}

export function closePanel(kind: PanelKind): void {
  panelOpen.value = { ...panelOpen.value, [kind]: false };
}

function focus_view(next: View, focus_selector?: string): void {
  window.requestAnimationFrame(() => {
    const root = document.querySelector<HTMLElement>(`[data-view-panel="${next}"]`);
    const explicit = focus_selector ? document.querySelector<HTMLElement>(focus_selector) : null;
    const first = root?.querySelector<HTMLElement>("button:not([disabled]), textarea:not([disabled]), input:not([disabled]), summary, [tabindex='0']");
    // 原生 popover 在 effect 中打开，等待下一帧后才能接收焦点。
    if (explicit && explicit.closest("[popover]:not(:popover-open)")) {
      window.requestAnimationFrame(() => explicit.focus());
      return;
    }
    (explicit ?? first ?? root)?.focus();
  });
}

/**
 * 直接更新视图属性与信号
 *
 * 根组件只在初次渲染时读取视图，之后由这里维护 DOM 属性，避免切换时重建两个面板。
 *
 * :param next: 要显示的视图。
 * :return: 无返回值。
 * :raises Error: 页面缺少工作区根元素时抛出。
 */
export function apply_view(next: View): void {
  const workspace = document.querySelector<HTMLElement>(".workspace");
  if (!workspace) {
    throw new Error("缺少工作区根元素");
  }
  workspace.setAttribute("data-view", next);
  for (const panel of Array.from(workspace.querySelectorAll<HTMLElement>("[data-view-panel]"))) {
    panel.toggleAttribute("inert", panel.dataset.viewPanel !== next);
  }
  view.value = next;
}

export function request_view(next: View, focus_selector?: string): void {
  localStorage.setItem("ftpa.view", next);
  if (view.value !== next) {
    apply_view(next);
  }
  focus_view(next, focus_selector);
}

export function set_density(next: Density): void {
  density.value = next;
  localStorage.setItem("ftpa.density", next);
}

export function set_font_size(next: FontSize): void {
  font_size.value = next;
  localStorage.setItem("ftpa.fontSize", next);
}

function saveSelection(): void {
  localStorage.setItem("ftpa.selection", JSON.stringify(selection.value));
}

function apply_selection(change: () => void): void {
  change();
  saveSelection();
}

const LOAD_RETRY_MS = 3000;
let loadTimer = 0;

/**
 * 拉取线索墙快照，数据未准备好时自动重试
 *
 * 服务端第一次构建快照期间会返回 503，此时保留等待页，每隔三秒重新请求。
 * 网络错误直接抛出，由调用方显示在等待页上。
 *
 * :param generation: 可选的快照版本号；不传时取最新版本。
 * :param onReady: 拿到快照并载入自选捕获后调用；自动重试成功时同样会调用。
 * :return: 成功拿到快照时为 true；服务端仍在准备时为 false。
 * :raises Error: 请求失败且不是 503。
 */
export async function load(generation?: number, onReady?: () => void): Promise<boolean> {
  window.clearTimeout(loadTimer);
  errorText.value = "";
  let next: KnowledgeGraph | null = null;
  try {
    next = await api.value.graph(generation);
  } catch (cause) {
    // 服务重启或网络中断时保持等待页并继续重试，避免页面停在无法操作的错误状态。
    errorText.value = cause instanceof Error ? cause.message : String(cause);
    loadTimer = window.setTimeout(() => {
      void load(generation, onReady).catch(() => {});
    }, LOAD_RETRY_MS);
    return false;
  }
  if (!next) {
    loadTimer = window.setTimeout(() => {
      void load(generation, onReady).catch((cause: unknown) => {
        errorText.value = cause instanceof Error ? cause.message : String(cause);
      });
    }, LOAD_RETRY_MS);
    return false;
  }
  graph.value = next;
  await reloadCapture();
  pullStatus();
  onReady?.();
  return true;
}

let CAPTURE_SEQ = 0;

/**
 * 重新拉取当前自选的捕获数据
 *
 * 请求序号用于丢弃过期响应，只有最新一次请求的结果会写入 capture。
 *
 * :return: 本次结果是否写入 capture；快照缺失或请求已被更新的请求取代时为 false。
 */
export async function reloadCapture(): Promise<boolean> {
  const current = graph.value;
  if (!current) {
    return false;
  }
  const seq = ++CAPTURE_SEQ;
  const next = await api.value.capture(current.generation, selection.value.watch.join("\n"));
  if (seq !== CAPTURE_SEQ) {
    return false;
  }
  capture.value = next;
  return true;
}

/**
 * 更新自选清单并重新拉取捕获数据
 *
 * :param watch: 新的自选清单，元素为股票代码或名称。
 * :return: 捕获数据是否已更新，语义与 reloadCapture 相同。
 */
export function setWatch(watch: string[]): Promise<boolean> {
  apply_selection(() => {
    selection.value = { ...selection.value, watch };
  });
  return reloadCapture();
}

/**
 * 全亮或熄灭某一类型的全部节点
 *
 * 批量计算在共享选择函数中完成，本函数负责更新信号并持久化。
 *
 * :param kind: 要调整的节点类型。
 * :param on: true 表示全亮，false 表示熄灭。
 * :return: 无返回值。
 */
export function set_kind_lit(kind: NodeKind, on: boolean): void {
  apply_selection(() => {
    selection.value = selection_with_kind(merged.value?.node ?? [], selection.value, kind, on);
  });
}

/**
 * 恢复当前自选的三跳默认选择
 *
 * 保留自选清单，恢复默认分类点亮，清除手动加入、手动排除和全部点亮。
 *
 * :return: 无返回值。
 */
export function reset_selection(): void {
  selection.value = { ...selection.value, kind: [...DEFAULT_KIND], include: [], exclude: [], all: false };
  saveSelection();
}

export function includeNode(id: NodeId): void {
  apply_selection(() => {
    const exclude = selection.value.exclude.filter((item) => item !== id);
    const include = selection.value.include.includes(id) ? selection.value.include : [...selection.value.include, id];
    selection.value = { ...selection.value, include, exclude };
  });
}

export function excludeNode(id: NodeId): void {
  selection.value = {
    ...selection.value,
    include: selection.value.include.filter((item) => item !== id),
    exclude: selection.value.exclude.includes(id) ? selection.value.exclude : [...selection.value.exclude, id],
  };
  saveSelection();
}

/**
 * 切换单个节点的点亮状态
 *
 * 已排除的节点再次点击会重新加入上下文；其他已亮节点点击后加入排除列表。
 *
 * :param id: 线索墙节点编号。
 * :return: 无返回值。
 */
export function toggleNode(id: NodeId): void {
  apply_selection(() => {
    const current = selection.value;
    const excluded = current.exclude.includes(id);
    if (excluded) {
      selection.value = {
        ...current,
        exclude: current.exclude.filter((item) => item !== id),
        include: current.include.includes(id) ? current.include : [...current.include, id],
      };
      return;
    }
    if (lit.value.has(id)) {
      selection.value = {
        ...current,
        include: current.include.filter((item) => item !== id),
        exclude: [...current.exclude, id],
      };
      return;
    }
    selection.value = {
      ...current,
      include: current.include.includes(id) ? current.include : [...current.include, id],
    };
  });
}

export function openTarget(next: Target): void {
  if (target.value) {
    history.value = [...history.value, target.value];
  }
  target.value = next;
  if (next) {
    openPanel("detail");
  }
}

export function open_clue(id: NodeId): void {
  pendingOpen.value = id;
  openTarget({ kind: "node", id });
  request_view("wall", "#detail .detail-close");
}

/**
 * 从线索详情发起提问
 *
 * 把线索加入点亮集合，关闭详情抽屉，切回对话视图并把问题预填进输入框。
 *
 * :param id: 提问所依据的线索编号。
 * :param question: 预填进输入框的问题文本。
 * :return: 无返回值。
 */
export function ask_about(id: NodeId, question: string): void {
  includeNode(id);
  chat_draft.value = question;
  closePanel("detail");
  request_view("chat", "#chat-input");
}

export function backTarget(): void {
  const previous = history.value.at(-1) ?? null;
  history.value = history.value.slice(0, -1);
  target.value = previous;
}

export function watchViewport(): void {
  const narrow = window.matchMedia("(max-width: 767px)");
  const landscape = window.matchMedia("(max-width: 767px) and (max-height: 479px) and (orientation: landscape)");
  const apply = () => {
    viewport.value = landscape.matches ? "narrowLandscape" : narrow.matches ? "narrow" : "wide";
  };
  narrow.addEventListener("change", apply);
  landscape.addEventListener("change", apply);
  apply();
}

let LAST_CAPTURE_GENERATION: number | null | undefined;

function pullStatus(): void {
  void api.value.status().then((body) => {
    const previous = LAST_CAPTURE_GENERATION;
    LAST_CAPTURE_GENERATION = body.captureGeneration;
    status.value = body;
    if (previous !== undefined && body.captureGeneration !== previous && graph.value) {
      void reloadCapture();
    }
  }).catch((cause: unknown) => {
    errorText.value = cause instanceof Error ? cause.message : String(cause);
  });
}

export function startStatus(): void {
  pullStatus();
  window.setInterval(pullStatus, 60000);
}

// 请求序号，selection 连续变化时丢弃过期响应
let CONTEXT_SEQ = 0;

/**
 * 拉取一次上下文文档并收敛状态
 *
 * :param generation: 快照版本号。
 * :param current_selection: 发起请求时的上下文选择。
 * :param seq: 请求序号，与最新序号不一致时丢弃结果。
 * :return: 无返回值。
 */
async function pull_context_doc(generation: number, current_selection: ContextSelection, seq: number): Promise<void> {
  const doc = await api.value.context(generation, current_selection);
  if (seq !== CONTEXT_SEQ) {
    return;
  }
  CONTEXT_DOC.value = context_doc_reduce(CONTEXT_DOC.value, { type: "success", doc });
}

/**
 * 监听线索墙与选择变化，防抖拉取上下文文档
 *
 * 服务端按 selection.watch 自行重算捕获，因此只依赖 graph 与 selection。
 * 任一依赖变化即进入加载态并重新计时；线索墙卸载时回到空闲。
 * 请求失败把错误消息写入 CONTEXT_DOC 的 error 状态，由界面如实呈现。
 *
 * :return: 无返回值。
 */
export function watch_context_doc(): void {
  const schedule = create_debounce((generation: number, current_selection: ContextSelection, seq: number) => {
    void pull_context_doc(generation, current_selection, seq).catch((cause: unknown) => {
      if (seq !== CONTEXT_SEQ) {
        return;
      }
      CONTEXT_DOC.value = context_doc_reduce(CONTEXT_DOC.value, {
        type: "failure",
        message: cause instanceof Error ? cause.message : String(cause),
      });
    });
  }, CONTEXT_DEBOUNCE_MS);
  effect(() => {
    const current = graph.value;
    const current_selection = selection.value;
    // peek 读取避免 effect 订阅 CONTEXT_DOC 自身造成循环
    if (!current) {
      schedule.cancel();
      CONTEXT_SEQ += 1;
      CONTEXT_DOC.value = context_doc_reduce(CONTEXT_DOC.peek(), { type: "reset" });
      return;
    }
    CONTEXT_SEQ += 1;
    CONTEXT_DOC.value = context_doc_reduce(CONTEXT_DOC.peek(), { type: "request" });
    schedule(current.generation, current_selection, CONTEXT_SEQ);
  });
}
