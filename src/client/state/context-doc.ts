import type { RenderedContext } from "../../shared/model.js";

// agent 免交互读取上下文 Markdown 的固定 DOM id
export const AGENT_CONTEXT_DOM_ID = "agent-context";
// selection 变化后重新拉取上下文文档的防抖间隔
export const CONTEXT_DEBOUNCE_MS = 300;

// 上下文文档的获取状态。loading 与 error 保留最近一次成功的文档，供界面明示陈旧内容。
export type ContextDocState =
  | { phase: "idle" }
  | { phase: "loading"; doc: RenderedContext | null }
  | { phase: "ready"; doc: RenderedContext }
  | { phase: "error"; doc: RenderedContext | null; message: string };

export type ContextDocAction =
  | { type: "request" }
  | { type: "success"; doc: RenderedContext }
  | { type: "failure"; message: string }
  | { type: "reset" };

function doc_of(state: ContextDocState): RenderedContext | null {
  return state.phase === "idle" ? null : state.doc;
}

/**
 * 收敛上下文文档的获取状态
 *
 * request 进入加载并保留旧文档，success 切换到新文档，failure 记录错误并保留旧文档，reset 回到空闲。
 * 不修改入参。
 *
 * :param state: 当前状态。
 * :param action: 状态动作。
 * :return: 新状态。
 */
export function context_doc_reduce(state: ContextDocState, action: ContextDocAction): ContextDocState {
  switch (action.type) {
    case "request":
      return { phase: "loading", doc: doc_of(state) };
    case "success":
      return { phase: "ready", doc: action.doc };
    case "failure":
      return { phase: "error", doc: doc_of(state), message: action.message };
    case "reset":
      return { phase: "idle" };
  }
}

/**
 * 取出 DOM 载体应展示的完整 Markdown
 *
 * :param state: 当前状态。
 * :return: 有文档时为其 markdown 原文；尚无文档时为空字符串。
 */
export function context_carrier_text(state: ContextDocState): string {
  return doc_of(state)?.markdown ?? "";
}

/**
 * 生成上下文状态栏与悬浮窗标题的状态摘要
 *
 * :param state: 当前状态。
 * :return: 中文摘要文本。ready 时含真实节点数与字符数，loading 时明示计算中。
 */
export function context_block_summary(state: ContextDocState): string {
  switch (state.phase) {
    case "idle":
      return "准备中";
    case "loading":
      return state.doc ? `${state.doc.digest.nodeId.length} 个节点 · 计算中` : "计算中";
    case "ready":
      return `${state.doc.digest.nodeId.length} 个节点 · ${(state.doc.digest.char / 10000).toFixed(1)} 万字`;
    case "error":
      return "获取失败";
  }
}

export interface Debounced<A extends unknown[]> {
  (...args: A): void;
  cancel(): void;
}

/**
 * 生成防抖函数
 *
 * 间隔内的连续调用只执行最后一次，cancel 撤销尚未执行的调用。
 *
 * :param fn: 目标函数。
 * :param wait_ms: 防抖间隔毫秒。
 * :return: 防抖包装函数，附 cancel 方法。
 */
export function create_debounce<A extends unknown[]>(fn: (...args: A) => void, wait_ms: number): Debounced<A> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const wrapped = (...args: A): void => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      timer = undefined;
      fn(...args);
    }, wait_ms);
  };
  wrapped.cancel = (): void => {
    clearTimeout(timer);
    timer = undefined;
  };
  return wrapped;
}