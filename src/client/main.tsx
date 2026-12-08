import { render } from "preact";
import { App, boot } from "./app.js";
import "./theme.css";

const root = document.querySelector("#app");
if (root) {
  // 清掉服务端预先渲染的等待页，Preact 会立即渲染同一套等待界面。
  root.replaceChildren();
  render(<App />, root);
  boot();
}
