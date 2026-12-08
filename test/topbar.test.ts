import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Window } from "happy-dom";
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { fixtureCapture, fixtureGraph } from "../src/client/fixture.js";
import { mockApi } from "../src/client/mock.js";
import { DEFAULT_CONTENT } from "../src/shared/model.js";

let browser: Window;
let container: HTMLElement;

beforeEach(() => {
  vi.resetModules();
  browser = new Window({ url: "http://127.0.0.1:4173/?mock=1" });
  vi.stubGlobal("window", browser);
  vi.stubGlobal("document", browser.document);
  vi.stubGlobal("navigator", browser.navigator);
  vi.stubGlobal("localStorage", browser.localStorage);
  vi.stubGlobal("Element", browser.Element);
  vi.stubGlobal("HTMLElement", browser.HTMLElement);
  vi.stubGlobal("Node", browser.Node);
  vi.stubGlobal("Event", browser.Event);
  vi.stubGlobal("KeyboardEvent", browser.KeyboardEvent);
  const host = browser.document.createElement("div");
  browser.document.body.appendChild(host);
  container = host as unknown as HTMLElement;
});

afterEach(async () => {
  await act(() => {
    render(null, container);
  });
  await browser.happyDOM.close();
  vi.unstubAllGlobals();
});

function button(text: string): HTMLButtonElement {
  const found = Array.from(container.querySelectorAll("button")).find((item) => item.textContent === text);
  if (!found) {
    throw new Error(`找不到按钮：${text}`);
  }
  return found as HTMLButtonElement;
}

function batch_input(): HTMLTextAreaElement {
  const found = container.querySelector<HTMLTextAreaElement>("#watch-batch-input");
  if (!found) {
    throw new Error("找不到自选编辑框");
  }
  return found;
}

async function click(text: string): Promise<void> {
  await act(() => {
    button(text).click();
  });
}

async function input_batch(value: string): Promise<void> {
  await act(() => {
    const input = batch_input();
    input.value = value;
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

/**
 * 用本地 mock 数据渲染真实顶栏
 *
 * :param watch: 测试开始时的自选清单。
 * :return: 顶栏使用的客户端状态模块。
 */
async function render_top_bar(watch: string[]) {
  const store = await import("../src/client/state/store.js");
  const { TopBar } = await import("../src/client/panel/panels.js");
  store.api.value = mockApi();
  store.graph.value = fixtureGraph;
  store.capture.value = fixtureCapture(watch.join("\n"));
  store.selection.value = { watch, kind: [...DEFAULT_CONTENT], include: [], exclude: [], all: false, section: [] };
  store.watch_open.value = false;
  store.watch_mode.value = "add";
  await act(() => {
    render(h(TopBar, null), container);
  });
  return store;
}

describe("顶栏快捷编辑自选", () => {
  it("编辑入口预填清单并移动焦点，添加入口明确恢复添加模式", async () => {
    await render_top_bar(["688981.SH", "300750.SZ"]);
    const edit = button("编辑自选");
    expect(edit.getAttribute("aria-controls")).toBe("watch-popover");
    expect(edit.getAttribute("aria-expanded")).toBe("false");

    await click("编辑自选");
    expect(edit.getAttribute("aria-expanded")).toBe("true");
    expect(batch_input().value).toBe("688981.SH\n300750.SZ");
    expect(browser.document.activeElement).toBe(batch_input());
    expect(container.querySelector("input[type=\"search\"]")).toBeNull();
    expect(container.querySelector("label[for=\"watch-batch-input\"]")?.textContent).toBe("编辑自选列表");
    expect(batch_input().getAttribute("name")).toBe("watchlist");
    expect(batch_input().getAttribute("aria-describedby")).toBe("watch-batch-help");
    expect(container.querySelector("#watch-batch-help")?.textContent).toContain("留空可清空");
    expect(button("保存自选").type).toBe("submit");

    await click("添加自选");
    expect(container.querySelector("input[type=\"search\"]")).not.toBeNull();
    expect(container.querySelector("label[for=\"watch-batch-input\"]")?.textContent).toBe("批量添加股票");
    expect(batch_input().value).toBe("");
    expect(button("确认添加").type).toBe("submit");
    expect(edit.getAttribute("aria-expanded")).toBe("false");
  });

  it("编辑提交替换整个清单，保留单一名称并允许清空", async () => {
    const store = await render_top_bar(["688981.SH"]);
    await click("编辑自选");
    await input_batch("宁德时代 300750\n中芯国际 688981");
    await click("保存自选");
    expect(store.selection.value.watch).toEqual(["300750", "688981"]);
    expect(store.watch_open.value).toBe(false);
    expect(batch_input().value).toBe("");

    await click("编辑自选");
    await input_batch("贵州茅台");
    await click("保存自选");
    expect(store.selection.value.watch).toEqual(["贵州茅台"]);

    await click("编辑自选");
    await input_batch("  \n  ");
    await click("保存自选");
    expect(store.selection.value.watch).toEqual([]);
    expect(store.watch_open.value).toBe(false);
    expect(store.notice.value).toBe("已清空自选");
    expect(Array.from(container.querySelectorAll("button")).some((item) => item.textContent === "编辑自选")).toBe(false);
  });

  it("Ctrl 加回车执行原生提交，输入法组合期间不提交", async () => {
    const store = await render_top_bar(["688981"]);
    await click("添加自选");
    await input_batch("300750");

    await act(() => {
      batch_input().dispatchEvent(new KeyboardEvent("keydown", {
        key: "Enter",
        ctrlKey: true,
        isComposing: true,
        bubbles: true,
        cancelable: true,
      }));
    });
    expect(store.selection.value.watch).toEqual(["688981"]);
    expect(store.watch_open.value).toBe(true);

    await act(async () => {
      batch_input().dispatchEvent(new KeyboardEvent("keydown", {
        key: "Enter",
        ctrlKey: true,
        isComposing: false,
        bubbles: true,
        cancelable: true,
      }));
      await Promise.resolve();
    });
    expect(store.selection.value.watch).toEqual(["688981", "300750"]);
    expect(store.watch_open.value).toBe(false);
  });

  it("添加自选后提示在捕获数据加载完成时自动消失", async () => {
    const store = await render_top_bar(["688981"]);
    let resolve_capture: (value: ReturnType<typeof fixtureCapture>) => void = () => {};
    const pending = new Promise<ReturnType<typeof fixtureCapture>>((resolve) => {
      resolve_capture = resolve;
    });
    store.api.value = { ...store.api.value, capture: () => pending };
    await click("添加自选");
    await input_batch("300750");
    await act(async () => {
      batch_input().dispatchEvent(new KeyboardEvent("keydown", {
        key: "Enter",
        ctrlKey: true,
        isComposing: false,
        bubbles: true,
        cancelable: true,
      }));
      await Promise.resolve();
    });
    expect(store.notice.value).toContain("已添加 1 只");

    await act(async () => {
      resolve_capture(fixtureCapture("688981\n300750"));
      await pending;
      await Promise.resolve();
    });
    expect(store.notice.value).toBe("");
  });
});
