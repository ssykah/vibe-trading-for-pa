import EdgeCurveProgram from "@sigma/edge-curve";
import { NodeBorderProgram } from "@sigma/node-border";
import Graph from "graphology";
import { useEffect, useRef } from "preact/hooks";
import Sigma from "sigma";
import type { NodeLabelDrawingFunction } from "sigma/rendering";
import { EDGE_KIND, NODE_KIND, UNLIT_COLOR } from "../../shared/graph-kind.js";
import type { EdgeKind, GraphEdge, GraphNode, NodeId, NodeKind } from "../../shared/model.js";
import {
  DENSITY_KIND,
  density,
  hideUnlit,
  hover,
  lit,
  merged,
  openTarget,
  pendingOpen,
  quoteByCode,
  target,
  wall_edge_focus,
  wall_focus,
} from "../state/store.js";

const HOVER_DELAY_MS = 220;
const FLY_DURATION_MS = 300;
const LABEL_COLOR = "#3a302f";
const LABEL_STROKE = "rgba(255, 255, 255, 0.85)";
const SELECTED_COLOR = "#1570d1";
const EDGE_ALPHA_LIT = 0.55;
const EDGE_ALPHA_DIM = 0.12;
const EDGE_ALPHA_RELATED = 0.32;
const EDGE_ALPHA_RELATED_DIM = 0.07;
const HOVER_FADE_ALPHA = 0.15;
const UNLIT_ALPHA = 0.55;
const CURVE_OFFSET = 0.12;
const CLUSTER_CENTER_ALPHA = 0.3;
const CLUSTER_LIT_ALPHA = 0.35;
const CLUSTER_DIM_ALPHA = 0.12;
const ZOOM_OUT_FACTOR = 1.5;
const FULL_ANGLE = Math.PI * 2;

const EDGE_FAMILY: Record<EdgeKind, { dash: number[]; width: number }> = {
  constituent: { dash: [], width: 1 },
  parent: { dash: [], width: 1 },
  map: { dash: [], width: 1 },
  belong: { dash: [], width: 1 },
  analyze: { dash: [2, 3], width: 1 },
  cite: { dash: [2, 3], width: 1 },
  mention: { dash: [], width: 0.6 },
  attach: { dash: [], width: 0.6 },
};

interface SceneContext {
  cluster: CanvasRenderingContext2D;
  link: CanvasRenderingContext2D;
  node: CanvasRenderingContext2D;
}

function hash(value: string): number {
  let result = 0;
  for (const char of value) {
    result = (result * 33 + char.charCodeAt(0)) % 1000;
  }
  return result / 1000;
}

/**
 * 把十六进制颜色转成带透明度的 rgba 字符串
 *
 * :param hex: 六位十六进制颜色，形如 #RRGGBB。
 * :param alpha: 透明度，取值 0 到 1。
 * :return: rgba 颜色字符串。
 */
function with_alpha(hex: string, alpha: number): string {
  const value = Number.parseInt(hex.slice(1), 16);
  return `rgba(${(value >> 16) & 255}, ${(value >> 8) & 255}, ${value & 255}, ${alpha})`;
}

/**
 * 按权重映射节点半径
 *
 * :param weight: 节点权重。
 * :return: 画布节点的基础半径。
 */
function radius_of(weight: number): number {
  return 6 + Math.sqrt(weight) * 1.6;
}

/**
 * 找出悬停线索及其一跳邻居
 *
 * 普通关系按无向边处理，返回值始终包含起点自身。
 *
 * :param edge: 当前全部关系。
 * :param id: 悬停线索编号；传 null 时返回空集合。
 * :return: 需要保持原透明度的线索编号集合。
 */
function neighbor_set(edge: GraphEdge[], id: NodeId | null): Set<NodeId> {
  const result = new Set<NodeId>();
  if (!id) {
    return result;
  }
  result.add(id);
  for (const item of edge) {
    if (item.source === id) {
      result.add(item.target);
    }
    if (item.target === id) {
      result.add(item.source);
    }
  }
  return result;
}

/**
 * 计算一个板块聚落包含的线索
 *
 * 从板块出发，沿行业映射、新闻归属与影响分析，再补入新闻语料与行业排行。
 *
 * :param graph: 合并后的线索墙。
 * :param sector_id: 板块节点编号。
 * :return: 聚落成员编号集合，包含板块自身。
 */
function cluster_member(graph: { node: GraphNode[]; edge: GraphEdge[] }, sector_id: NodeId): Set<NodeId> {
  const node_by_id = new Map(graph.node.map((item) => [item.id, item]));
  const member = new Set<NodeId>([sector_id]);
  const queue: NodeId[] = [sector_id];
  let index = 0;
  while (index < queue.length) {
    const current = queue[index]!;
    index += 1;
    const current_kind = node_by_id.get(current)?.body.kind;
    for (const edge of graph.edge) {
      if (edge.source !== current) {
        continue;
      }
      const next_kind = node_by_id.get(edge.target)?.body.kind;
      if (!next_kind || member.has(edge.target)) {
        continue;
      }
      const from_sector = current === sector_id && ["map", "belong", "analyze"].includes(edge.kind);
      const from_sw = current_kind === "sw" && next_kind === "rank" && edge.kind === "attach";
      const from_analysis = current_kind === "analysis" && next_kind === "news" && edge.kind === "cite";
      if (from_sector || from_sw || from_analysis) {
        member.add(edge.target);
        queue.push(edge.target);
      }
    }
  }
  return member;
}

/**
 * 绘制单个线索节点的形状
 *
 * market 为双同心圆，rank 为圆角方，analysis 为六边形，其余类型为实心圆。
 *
 * :param context: 节点 Canvas 的二维绘图上下文。
 * :param kind: 线索类型。
 * :param x: 节点中心的横坐标，单位为 CSS 像素。
 * :param y: 节点中心的纵坐标，单位为 CSS 像素。
 * :param radius: 节点半径，单位为 CSS 像素。
 * :param color: 当前节点颜色。
 * :return: 无返回值。
 */
function draw_node_shape(
  context: CanvasRenderingContext2D,
  kind: NodeKind,
  x: number,
  y: number,
  radius: number,
  color: string,
): void {
  context.fillStyle = color;
  context.strokeStyle = color;
  context.lineWidth = 2;
  if (kind === "rank") {
    const side = radius * 1.7;
    context.beginPath();
    context.roundRect(x - side / 2, y - side / 2, side, side, 2);
    context.fill();
    return;
  }
  if (kind === "analysis") {
    context.beginPath();
    for (let index = 0; index < 6; index += 1) {
      const angle = Math.PI / 6 + index * Math.PI / 3;
      const point_x = x + Math.cos(angle) * radius;
      const point_y = y + Math.sin(angle) * radius;
      if (index === 0) {
        context.moveTo(point_x, point_y);
      } else {
        context.lineTo(point_x, point_y);
      }
    }
    context.closePath();
    context.fill();
    return;
  }
  context.beginPath();
  context.arc(x, y, radius, 0, FULL_ANGLE);
  context.fill();
  if (kind === "market") {
    context.beginPath();
    context.arc(x, y, Math.max(2, radius * 0.52), 0, FULL_ANGLE);
    context.strokeStyle = "rgba(255, 255, 255, 0.92)";
    context.lineWidth = 2;
    context.stroke();
  }
}

/**
 * 绘制板块聚落的径向渐变椭圆
 *
 * 椭圆跟随相机重绘，中心颜色透明度为 30%；有亮起成员时整体透明度为 0.35，否则为 0.12。
 *
 * :param context: 聚落 Canvas 的二维绘图上下文。
 * :param renderer: sigma 实例，用于读取节点显示位置。
 * :param graph: 合并后的线索墙。
 * :param lit_id: 当前点亮线索编号集合。
 * :return: 无返回值。
 */
function draw_cluster(
  context: CanvasRenderingContext2D,
  renderer: Sigma,
  graph: { node: GraphNode[]; edge: GraphEdge[] },
  lit_id: Set<NodeId>,
): void {
  const dimensions = renderer.getDimensions();
  context.clearRect(0, 0, dimensions.width, dimensions.height);
  for (const sector of graph.node) {
    if (sector.body.kind !== "sector") {
      continue;
    }
    const member = cluster_member(graph, sector.id);
    const point: { x: number; y: number }[] = [];
    let has_lit = false;
    for (const id of member) {
      const display = renderer.getNodeDisplayData(id);
      if (!display || display.hidden) {
        continue;
      }
      point.push(renderer.framedGraphToViewport(display));
      if (lit_id.has(id)) {
        has_lit = true;
      }
    }
    if (point.length === 0) {
      continue;
    }
    const center_x = point.reduce((total, item) => total + item.x, 0) / point.length;
    const center_y = point.reduce((total, item) => total + item.y, 0) / point.length;
    const radius_x = Math.max(48, ...point.map((item) => Math.abs(item.x - center_x) + 36));
    const radius_y = Math.max(42, ...point.map((item) => Math.abs(item.y - center_y) + 30));
    const color = NODE_KIND.sector.color;
    context.save();
    context.translate(center_x, center_y);
    context.scale(radius_x, radius_y);
    context.globalAlpha = has_lit ? CLUSTER_LIT_ALPHA : CLUSTER_DIM_ALPHA;
    const gradient = context.createRadialGradient(0, 0, 0, 0, 0, 1);
    gradient.addColorStop(0, with_alpha(color, CLUSTER_CENTER_ALPHA));
    gradient.addColorStop(1, with_alpha(color, 0));
    context.fillStyle = gradient;
    context.beginPath();
    context.arc(0, 0, 1, 0, FULL_ANGLE);
    context.fill();
    context.restore();
  }
}

/**
 * 在连线中点绘制关系类型标签
 *
 * :param context: 连线 Canvas 的二维绘图上下文。
 * :param edge: 当前关系。
 * :param x: 标签中心横坐标。
 * :param y: 标签中心纵坐标。
 * :return: 无返回值。
 */
function draw_edge_label(context: CanvasRenderingContext2D, edge: GraphEdge, x: number, y: number): void {
  const label = EDGE_KIND[edge.kind].label;
  context.save();
  context.font = '11px "PingFang SC", "Noto Sans SC", sans-serif';
  const width = context.measureText(label).width + 12;
  context.fillStyle = "rgba(255, 255, 255, 0.96)";
  context.beginPath();
  context.roundRect(x - width / 2, y - 10, width, 20, 4);
  context.fill();
  context.fillStyle = LABEL_COLOR;
  context.textAlign = "center";
  context.textBaseline = "middle";
  context.fillText(label, x, y + 0.5);
  context.restore();
}

/**
 * 绘制四族连线及悬停标签
 *
 * 归属为实线，检索为 4 3 虚线，依据为 2 3 点线，关联为较细的实线。
 * 颜色取起点线索类型色，点亮与熄灭使用不同透明度。
 *
 * :param context: 连线 Canvas 的二维绘图上下文。
 * :param renderer: sigma 实例。
 * :param graph: 合并后的线索墙。
 * :param lit_id: 当前点亮线索编号集合。
 * :param focus_id: 当前悬停节点编号。
 * :param focus_edge: 当前悬停关系编号。
 * :return: 无返回值。
 */
function draw_link(
  context: CanvasRenderingContext2D,
  renderer: Sigma,
  graph: { node: GraphNode[]; edge: GraphEdge[] },
  lit_id: Set<NodeId>,
  focus_id: NodeId | null,
  focus_edge: string | null,
): void {
  const dimensions = renderer.getDimensions();
  context.clearRect(0, 0, dimensions.width, dimensions.height);
  const node_by_id = new Map(graph.node.map((item) => [item.id, item]));
  for (const edge of graph.edge) {
    const display = renderer.getEdgeDisplayData(edge.id);
    const source_display = renderer.getNodeDisplayData(edge.source);
    const target_display = renderer.getNodeDisplayData(edge.target);
    if (!display || display.hidden || !source_display || !target_display || source_display.hidden || target_display.hidden) {
      continue;
    }
    const source = renderer.framedGraphToViewport(source_display);
    const target = renderer.framedGraphToViewport(target_display);
    const delta_x = target.x - source.x;
    const delta_y = target.y - source.y;
    const control_x = (source.x + target.x) / 2 - delta_y * CURVE_OFFSET;
    const control_y = (source.y + target.y) / 2 + delta_x * CURVE_OFFSET;
    const incident = focus_id !== null && (edge.source === focus_id || edge.target === focus_id);
    const hovered_edge = focus_edge === edge.id;
    const on = lit_id.has(edge.source) && lit_id.has(edge.target);
    const related = edge.kind === "mention" || edge.kind === "attach";
    let alpha = related
      ? on ? EDGE_ALPHA_RELATED : EDGE_ALPHA_RELATED_DIM
      : on ? EDGE_ALPHA_LIT : EDGE_ALPHA_DIM;
    if (focus_id !== null && !incident) {
      alpha = HOVER_FADE_ALPHA;
    }
    if (incident || hovered_edge) {
      alpha = on ? EDGE_ALPHA_LIT : EDGE_ALPHA_DIM;
    }
    const source_kind = node_by_id.get(edge.source)?.body.kind;
    const color = source_kind ? NODE_KIND[source_kind].color : UNLIT_COLOR;
    const family = EDGE_FAMILY[edge.kind];
    context.save();
    context.strokeStyle = with_alpha(color, alpha);
    context.lineWidth = incident || hovered_edge ? 3 : family.width;
    context.setLineDash(family.dash);
    context.beginPath();
    context.moveTo(source.x, source.y);
    context.quadraticCurveTo(control_x, control_y, target.x, target.y);
    context.stroke();
    context.restore();
    if (incident || hovered_edge) {
      const label_x = source.x * 0.25 + control_x * 0.5 + target.x * 0.25;
      const label_y = source.y * 0.25 + control_y * 0.5 + target.y * 0.25;
      draw_edge_label(context, edge, label_x, label_y);
    }
  }
}

/**
 * 绘制全部可见线索节点
 *
 * 悬停时目标及一跳邻居保持原透明度，其余节点淡到 0.15。亮起节点带同色外发光，
 * 自选股票使用涨跌色描边，未点亮节点为灰色、七成尺寸且不显示标签。
 *
 * :param context: 节点 Canvas 的二维绘图上下文。
 * :param renderer: sigma 实例。
 * :param graph: 合并后的线索墙。
 * :param lit_id: 当前点亮线索编号集合。
 * :param focus_id: 当前悬停节点编号。
 * :param selected_id: 当前详情抽屉对应的节点编号。
 * :return: 无返回值。
 */
function draw_node(
  context: CanvasRenderingContext2D,
  renderer: Sigma,
  graph: { node: GraphNode[]; edge: GraphEdge[] },
  lit_id: Set<NodeId>,
  focus_id: NodeId | null,
  selected_id: NodeId | null,
): void {
  const dimensions = renderer.getDimensions();
  context.clearRect(0, 0, dimensions.width, dimensions.height);
  const keep = neighbor_set(graph.edge, focus_id);
  const ordered = [...graph.node].sort((left, right) => {
    const left_selected = left.id === selected_id ? 1 : 0;
    const right_selected = right.id === selected_id ? 1 : 0;
    if (left_selected !== right_selected) {
      return left_selected - right_selected;
    }
    return Number(lit_id.has(left.id)) - Number(lit_id.has(right.id));
  });
  for (const node of ordered) {
    const display = renderer.getNodeDisplayData(node.id);
    if (!display || display.hidden) {
      continue;
    }
    const point = renderer.framedGraphToViewport(display);
    const radius = renderer.scaleSize(display.size);
    const on = lit_id.has(node.id);
    const faded = focus_id !== null && !keep.has(node.id);
    const color = on ? NODE_KIND[node.body.kind].color : UNLIT_COLOR;
    context.save();
    context.globalAlpha = faded ? HOVER_FADE_ALPHA : on ? 1 : UNLIT_ALPHA;
    if (on) {
      context.fillStyle = with_alpha(color, 0.15);
      context.beginPath();
      context.arc(point.x, point.y, radius + 6, 0, FULL_ANGLE);
      context.fill();
    }
    draw_node_shape(context, node.body.kind, point.x, point.y, radius, color);
    if (on) {
      let border_color = "#ffffff";
      let border_width = 2;
      if (node.body.kind === "stock") {
        const change = quoteByCode.peek().get(node.body.code)?.changePct ?? node.body.quote?.changePct ?? null;
        border_color = change !== null && change < 0 ? "#158353" : "#c0434c";
        border_width = 3;
      }
      if (node.id === selected_id) {
        border_color = SELECTED_COLOR;
      }
      context.strokeStyle = border_color;
      context.lineWidth = border_width;
      context.beginPath();
      context.arc(point.x, point.y, radius, 0, FULL_ANGLE);
      context.stroke();
    }
    context.restore();
  }
}

/**
 * 更新选中节点的呼吸环位置
 *
 * :param renderer: sigma 实例。
 * :param ring: 呼吸环 DOM 元素。
 * :param selected_id: 当前选中节点编号。
 * :return: 无返回值；节点隐藏或不存在时隐藏呼吸环。
 */
function update_selection_ring(renderer: Sigma, ring: HTMLDivElement | null, selected_id: NodeId | null): void {
  if (!ring) {
    return;
  }
  const display = selected_id ? renderer.getNodeDisplayData(selected_id) : undefined;
  if (!display || display.hidden) {
    ring.hidden = true;
    return;
  }
  const point = renderer.framedGraphToViewport(display);
  const radius = renderer.scaleSize(display.size) + 9;
  ring.hidden = false;
  ring.style.left = `${point.x}px`;
  ring.style.top = `${point.y}px`;
  ring.style.width = `${radius * 2}px`;
  ring.style.height = `${radius * 2}px`;
}

/**
 * 重绘聚落、连线、节点和选中呼吸环
 *
 * :param renderer: sigma 实例。
 * :param context: 三个自定义 Canvas 图层的绘图上下文。
 * :param ring: 选中节点的呼吸环元素。
 * :return: 无返回值。
 */
function draw_scene(renderer: Sigma, context: SceneContext, ring: HTMLDivElement | null): void {
  const graph = merged.peek();
  if (!graph) {
    const dimensions = renderer.getDimensions();
    context.cluster.clearRect(0, 0, dimensions.width, dimensions.height);
    context.link.clearRect(0, 0, dimensions.width, dimensions.height);
    context.node.clearRect(0, 0, dimensions.width, dimensions.height);
    if (ring) {
      ring.hidden = true;
    }
    return;
  }
  const lit_id = new Set(lit.peek().keys());
  const focus_id = wall_focus.peek();
  const selected = target.peek();
  const selected_id = selected?.kind === "node" ? selected.id : null;
  draw_cluster(context.cluster, renderer, graph, lit_id);
  draw_link(context.link, renderer, graph, lit_id, focus_id, wall_edge_focus.peek());
  draw_node(context.node, renderer, graph, lit_id, focus_id, selected_id);
  update_selection_ring(renderer, ring, selected_id);
}

/**
 * 绘制带半透明白色描边的节点标签
 *
 * :param context: sigma 的标签绘图上下文。
 * :param data: sigma 计算后的节点位置、半径与文字。
 * :param settings: sigma 的字号、字体与字重设置。
 * :return: 无返回值。
 */
const draw_node_label: NodeLabelDrawingFunction = (context, data, settings) => {
  if (!data.label) {
    return;
  }
  const x = data.x + data.size + 5;
  const y = data.y;
  context.save();
  context.font = `${settings.labelWeight} ${settings.labelSize}px ${settings.labelFont}`;
  context.textAlign = "left";
  context.textBaseline = "middle";
  context.lineJoin = "round";
  context.lineWidth = 3;
  context.strokeStyle = LABEL_STROKE;
  context.strokeText(data.label, x, y);
  context.fillStyle = LABEL_COLOR;
  context.fillText(data.label, x, y);
  context.restore();
};

/**
 * 把相机移到指定线索
 *
 * 相机使用 sigma 归一化后的坐标，因此读取节点显示数据而不是 graphology 原始属性。
 *
 * :param renderer: sigma 实例。
 * :param id: 目标节点编号。
 * :return: 无返回值；节点不存在时相机不动。
 */
function fly_to(renderer: Sigma, id: NodeId): void {
  const display = renderer.getNodeDisplayData(id);
  if (!display) {
    return;
  }
  const reduce_motion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  void renderer.getCamera().animate({ x: display.x, y: display.y }, { duration: reduce_motion ? 0 : FLY_DURATION_MS });
}

/**
 * 把新增节点和边加入 graphology，并保留已有节点坐标
 *
 * :param graph: sigma 使用的 graphology 图。
 * :param node: 当前全部线索节点。
 * :param edge: 当前全部关系。
 * :return: 无返回值。
 */
function place(graph: Graph, node: GraphNode[], edge: GraphEdge[]): void {
  const sector = node.filter((item) => item.body.kind === "sector");
  const sector_at = new Map<string, { x: number; y: number }>();
  sector.forEach((item, index) => {
    const angle = (index / Math.max(sector.length, 1)) * FULL_ANGLE;
    sector_at.set(item.id, { x: Math.cos(angle) * 8, y: Math.sin(angle) * 8 });
  });
  const owner = new Map<string, string>();
  for (const item of edge) {
    if (item.source.startsWith("sector:") && !owner.has(item.target)) {
      owner.set(item.target, item.source);
    }
  }
  for (const item of node) {
    if (graph.hasNode(item.id)) {
      continue;
    }
    const base = sector_at.get(item.id) ?? sector_at.get(owner.get(item.id) ?? "") ?? { x: 0, y: 0 };
    const angle = hash(item.id) * FULL_ANGLE;
    const radius = item.body.kind === "sector" ? 0 : 1.4 + hash(`${item.id}r`);
    graph.addNode(item.id, {
      x: base.x + Math.cos(angle) * radius,
      y: base.y + Math.sin(angle) * radius,
      size: radius_of(item.weight),
      label: item.label,
      color: NODE_KIND[item.body.kind].color,
      type: "border",
      fixed: false,
    });
  }
  for (const item of edge) {
    if (!graph.hasNode(item.source) || !graph.hasNode(item.target) || graph.hasEdge(item.id)) {
      continue;
    }
    graph.addEdgeWithKey(item.id, item.source, item.target, { label: EDGE_KIND[item.kind].label, size: 1, type: "curve" });
  }
}

export function GraphCanvas() {
  const ref = useRef<HTMLDivElement>(null);
  const ring_ref = useRef<HTMLDivElement>(null);
  const sigma_ref = useRef<Sigma | null>(null);
  const graph_ref = useRef(new Graph());
  // 在组件渲染期间读取信号，画布才会跟随点亮状态重绘。
  const current_graph = merged.value;
  const current_lit = lit.value;
  const current_hide_unlit = hideUnlit.value;
  const current_target = target.value;
  const current_density = density.value;
  const current_focus = wall_focus.value;
  const current_focus_edge = wall_edge_focus.value;
  const current_pending = pendingOpen.value;

  useEffect(() => {
    const element = ref.current;
    if (!element) {
      return;
    }
    const renderer = new Sigma(graph_ref.current, element, {
      defaultEdgeType: "curve",
      edgeProgramClasses: { curve: EdgeCurveProgram },
      nodeProgramClasses: { border: NodeBorderProgram },
      labelRenderedSizeThreshold: 8,
      renderEdgeLabels: false,
      enableEdgeEvents: true,
      zIndex: true,
      labelFont: '"PingFang SC", "Noto Sans SC", sans-serif',
      labelSize: 11,
      labelWeight: "400",
      labelColor: { color: LABEL_COLOR },
      defaultEdgeColor: UNLIT_COLOR,
      defaultDrawNodeLabel: draw_node_label,
      defaultDrawNodeHover: draw_node_label,
    });
    // 自定义图层负责聚落、四族连线与四种特殊节点形状，sigma 继续负责拾取和事件。
    renderer.createCanvas("cluster", { beforeLayer: "edges" });
    renderer.createCanvas("link", { afterLayer: "edges" });
    renderer.createCanvas("shape", { afterLayer: "nodes" });
    const canvas = renderer.getCanvases();
    const scene_context: SceneContext = {
      cluster: canvas.cluster!.getContext("2d")!,
      link: canvas.link!.getContext("2d")!,
      node: canvas.shape!.getContext("2d")!,
    };

    let hover_timer = 0;
    let dragged_node: NodeId | null = null;
    let drag_moved = false;
    const camera = renderer.getCamera();

    function finish_drag(): void {
      if (dragged_node) {
        graph_ref.current.setNodeAttribute(dragged_node, "fixed", true);
      }
      dragged_node = null;
      camera.enable();
    }

    renderer.on("enterNode", ({ node, event }) => {
      window.clearTimeout(hover_timer);
      wall_focus.value = node as NodeId;
      wall_edge_focus.value = null;
      const point = { id: node as NodeId, x: event.x, y: event.y };
      hover_timer = window.setTimeout(() => {
        hover.value = point;
      }, HOVER_DELAY_MS);
    });
    renderer.on("leaveNode", () => {
      window.clearTimeout(hover_timer);
      wall_focus.value = null;
      hover_timer = window.setTimeout(() => {
        // 指针移到悬浮卡上时保留卡片，方便滚动内容。
        if (document.querySelector(".hover-card:hover")) {
          return;
        }
        hover.value = null;
      }, HOVER_DELAY_MS);
    });
    renderer.on("enterEdge", ({ edge }) => {
      wall_edge_focus.value = edge;
    });
    renderer.on("leaveEdge", () => {
      wall_edge_focus.value = null;
    });
    renderer.on("downNode", ({ node, event }) => {
      event.preventSigmaDefault();
      window.clearTimeout(hover_timer);
      hover.value = null;
      wall_focus.value = null;
      dragged_node = node as NodeId;
      drag_moved = false;
      camera.disable();
    });
    renderer.getMouseCaptor().on("mousemovebody", (event) => {
      if (!dragged_node) {
        return;
      }
      const point = renderer.viewportToGraph({ x: event.x, y: event.y });
      graph_ref.current.setNodeAttribute(dragged_node, "x", point.x);
      graph_ref.current.setNodeAttribute(dragged_node, "y", point.y);
      drag_moved = true;
      event.preventSigmaDefault();
      event.original.preventDefault();
    });
    renderer.getTouchCaptor().on("touchmovebody", (event) => {
      const touch = event.touches[0];
      if (!dragged_node || !touch) {
        return;
      }
      const point = renderer.viewportToGraph(touch);
      graph_ref.current.setNodeAttribute(dragged_node, "x", point.x);
      graph_ref.current.setNodeAttribute(dragged_node, "y", point.y);
      drag_moved = true;
      event.preventSigmaDefault();
      event.original.preventDefault();
    });
    renderer.getMouseCaptor().on("mouseup", finish_drag);
    renderer.getTouchCaptor().on("touchup", finish_drag);
    renderer.on("clickNode", ({ node }) => {
      hover.value = null;
      if (drag_moved) {
        drag_moved = false;
        return;
      }
      const id = node as NodeId;
      openTarget({ kind: "node", id });
      fly_to(renderer, id);
    });
    renderer.on("clickEdge", ({ edge }) => {
      hover.value = null;
      openTarget({ kind: "edge", id: edge });
    });
    renderer.on("clickStage", () => {
      hover.value = null;
      wall_focus.value = null;
      wall_edge_focus.value = null;
      target.value = null;
      drag_moved = false;
    });
    renderer.on("doubleClickStage", ({ event }) => {
      event.preventSigmaDefault();
      const reduce_motion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      void camera.animatedUnzoom({ factor: ZOOM_OUT_FACTOR, duration: reduce_motion ? 0 : FLY_DURATION_MS });
    });
    renderer.on("afterRender", () => {
      draw_scene(renderer, scene_context, ring_ref.current);
      const current = hover.peek();
      if (!current) {
        return;
      }
      const display = renderer.getNodeDisplayData(current.id);
      if (!display) {
        return;
      }
      const point = renderer.framedGraphToViewport(display);
      // 只在节点位置明显变化时更新，避免相机静止时反复触发渲染。
      if (Math.abs(point.x - current.x) < 1 && Math.abs(point.y - current.y) < 1) {
        return;
      }
      hover.value = { ...current, x: point.x, y: point.y };
    });
    sigma_ref.current = renderer;
    return () => {
      window.clearTimeout(hover_timer);
      finish_drag();
      renderer.kill();
      sigma_ref.current = null;
    };
  }, []);

  // 回答里的线索胶囊跳转过来时把相机移到该线索。
  useEffect(() => {
    const renderer = sigma_ref.current;
    if (!renderer || !current_pending) {
      return;
    }
    fly_to(renderer, current_pending);
    pendingOpen.value = null;
  }, [current_pending]);

  useEffect(() => {
    const renderer = sigma_ref.current;
    const graph = graph_ref.current;
    if (!current_graph || !renderer) {
      return;
    }
    const alive = new Set(current_graph.node.map((item) => item.id));
    graph.forEachNode((id) => {
      if (!alive.has(id as NodeId)) {
        graph.dropNode(id);
      }
    });
    const alive_edge = new Set(current_graph.edge.map((item) => item.id));
    graph.forEachEdge((id) => {
      if (!alive_edge.has(id)) {
        graph.dropEdge(id);
      }
    });
    place(graph, current_graph.node, current_graph.edge);
    const node_by_id = new Map(current_graph.node.map((item) => [item.id, item]));
    const edge_by_id = new Map(current_graph.edge.map((item) => [item.id, item]));
    const density_kind = new Set<NodeKind>(DENSITY_KIND[current_density]);
    const keep = neighbor_set(current_graph.edge, current_focus);
    renderer.setSetting("nodeReducer", (node, data) => {
      const id = node as NodeId;
      const kind = node_by_id.get(id)?.body.kind;
      if (!kind || !density_kind.has(kind)) {
        return { ...data, hidden: true };
      }
      const on = current_lit.has(id);
      if (!on && current_hide_unlit) {
        return { ...data, hidden: true };
      }
      const focused = current_focus !== null && keep.has(id);
      return {
        ...data,
        hidden: false,
        color: on ? NODE_KIND[kind].color : UNLIT_COLOR,
        size: on ? data.size : Number(data.size) * 0.7,
        label: on || focused ? data.label : "",
        forceLabel: focused || (on && (kind === "sector" || kind === "stock")),
        highlighted: false,
        zIndex: on ? 1 : 0,
        borderColor: "#ffffff",
        borderSize: 0.08,
      };
    });
    renderer.setSetting("edgeReducer", (edge, data) => {
      const link = edge_by_id.get(edge);
      const source_kind = link ? node_by_id.get(link.source)?.body.kind : undefined;
      const target_kind = link ? node_by_id.get(link.target)?.body.kind : undefined;
      const drawn = source_kind !== undefined && target_kind !== undefined && density_kind.has(source_kind) && density_kind.has(target_kind);
      const on = link ? current_lit.has(link.source) && current_lit.has(link.target) : false;
      const incident = current_focus !== null && link !== undefined && (link.source === current_focus || link.target === current_focus);
      const color = source_kind ? NODE_KIND[source_kind].color : UNLIT_COLOR;
      return {
        ...data,
        hidden: !drawn || (!on && current_hide_unlit),
        size: incident || current_focus_edge === edge ? 3 : EDGE_FAMILY[link?.kind ?? "attach"].width,
        color: with_alpha(color, on ? EDGE_ALPHA_LIT : EDGE_ALPHA_DIM),
      };
    });
    renderer.setSetting("labelRenderedSizeThreshold", 8);
    renderer.refresh();
  }, [current_graph, current_lit, current_hide_unlit, current_target, current_density, current_focus, current_focus_edge]);

  return (
    <div class="graph-shell">
      <div id="graph-canvas" ref={ref} />
      <div class="selection-ring" ref={ring_ref} hidden aria-hidden="true" />
    </div>
  );
}
