import { useEffect } from "preact/hooks";
import { GraphCanvas } from "./graph/canvas.js";
import { Advanced, AgentContextCarrier, ChatPanel, Detail, Legend, LoadingPage, NodeHoverCard, TopBar, WallControls } from "./panel/panels.js";
import { api, apply_view, errorText, load, request_view, selection, setWatch, startStatus, view, watch_context_doc, watchViewport } from "./state/store.js";
import { mockApi } from "./mock.js";

export function App() {
  const current_view = view.peek();

  useEffect(() => {
    function on_keydown(event: KeyboardEvent): void {
      if (event.defaultPrevented) {
        return;
      }
      const native_popover = "popover" in HTMLElement.prototype && document.querySelector("[popover]:popover-open");
      const fallback_popover = document.querySelector(".layer-open");
      if (event.key === "Escape" && view.value === "wall" && !native_popover && !fallback_popover) {
        request_view("chat");
        return;
      }
      const current_target = event.target;
      const editing = current_target instanceof Element && current_target.closest("input, textarea, [contenteditable='true']");
      if (editing || event.metaKey || event.ctrlKey || event.altKey || native_popover || fallback_popover) {
        return;
      }
      if (event.key === "1") {
        request_view("chat");
      }
      if (event.key === "2") {
        request_view("wall");
      }
    }
    document.addEventListener("keydown", on_keydown);
    return () => document.removeEventListener("keydown", on_keydown);
  }, []);

  return (
    <main class="workspace" data-view={current_view}>
      <TopBar />
      <div class="view-stage">
        <section
          class="view-panel chat-view"
          data-view-panel="chat"
          aria-label="对话视图"
          tabIndex={-1}
          inert={current_view !== "chat"}
        >
          <ChatPanel />
        </section>
        <section
          class="view-panel wall-view"
          data-view-panel="wall"
          aria-label="线索墙视图"
          tabIndex={-1}
          inert={current_view !== "wall"}
        >
          <WallControls />
          <div class="wall-layout">
            <Legend />
            <div class="wall-stage"><GraphCanvas /></div>
          </div>
        </section>
      </div>
      <Detail />
      <NodeHoverCard />
      <Advanced />
      <AgentContextCarrier />
      {errorText.value ? <p class="banner" role="alert">{errorText.value}</p> : null}
      <LoadingPage />
    </main>
  );
}

export function boot(): void {
  const params = new URLSearchParams(location.search);
  if (params.get("mock") === "1") {
    api.value = mockApi();
  }
  if (params.get("view") === "wall") {
    apply_view("wall");
  }
  const holding = params.get("holding");
  watchViewport();
  startStatus();
  watch_context_doc();
  void load(undefined, () => {
    if (holding) {
      setWatch([...new Set([...selection.value.watch, holding])]);
    }
  }).catch((cause: unknown) => {
    errorText.value = cause instanceof Error ? cause.message : String(cause);
  });
}
