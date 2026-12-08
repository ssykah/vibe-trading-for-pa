import type { AppConfig } from "./config.js";
import { buildSnapshot, type PipelineDeps } from "./pipeline.js";
import { SnapshotStore } from "./snapshot.js";
import type { RefreshTicket } from "../shared/model.js";

const SCHEDULE_CHECK_INTERVAL_MS = 600000;

const BEIJING_CLOCK_FORMAT = new Intl.DateTimeFormat("en-US", {
  timeZone: "Asia/Shanghai",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

export interface RefreshStatus {
  running: boolean;
  startedAt: string | null;
  latestGeneration: number | null;
  generatedAt: string | null;
  stale: boolean;
  error: string | null;
}

export function needRequestRefresh(
  lastRefreshAt: number,
  now: number,
  running: boolean,
  afterMinute: number,
): boolean {
  if (running || lastRefreshAt === 0) {
    return false;
  }
  return now - lastRefreshAt > afterMinute * 60000;
}

export interface BeijingClock {
  dateKey: string;
  timeKey: string;
}

/**
 * 把任意时刻换算成北京时间的日期键与时刻键。
 *
 * 时刻统一按 24 小时制输出，供固定时刻刷新比对使用。
 *
 * :param now: 待换算的时刻。
 * :return: `dateKey` 为 `YYYY-MM-DD`，`timeKey` 为 `HH:mm`。
 */
export function beijingClock(now: Date): BeijingClock {
  const parts = BEIJING_CLOCK_FORMAT.formatToParts(now);
  const valueOf = (type: Intl.DateTimeFormatPartTypes): string => parts.find((part) => part.type === type)?.value ?? "";
  return {
    dateKey: `${valueOf("year")}-${valueOf("month")}-${valueOf("day")}`,
    timeKey: `${valueOf("hour")}:${valueOf("minute")}`,
  };
}

/**
 * 判断当前北京时间是否到达一个尚未处理的固定刷新时刻。
 *
 * 调度每 10 分钟检查一次，取当前时间之前最近的固定时刻。当天还没有固定时刻到点、
 * 或该时刻已经处理过时返回 null。到达新时刻时返回该时刻的槽位键，
 * 并由 `refresh` 说明此刻是否真的执行刷新：正在刷新、从未刷新过、或距上次刷新不足最小间隔时为 false。
 *
 * :param schedule: 固定刷新时刻列表，元素形如 `HH:mm`，按北京时间解释。
 * :param handledSlot: 当天已经处理过的槽位键，格式为 `YYYY-MM-DD HH:mm`，没有时为 null。
 * :param now: 当前时刻。
 * :param lastRefreshAt: 上次刷新的毫秒时间戳，从未刷新时为 0。
 * :param running: 当前是否有刷新正在执行。
 * :param minGapMinute: 距上次刷新至少经过的分钟数。
 * :return: 没有待处理的固定时刻时返回 null，否则返回 `{ slot, refresh }`。
 */
export function dueScheduledRefresh(
  schedule: readonly string[],
  handledSlot: string | null,
  now: Date,
  lastRefreshAt: number,
  running: boolean,
  minGapMinute: number,
): { slot: string; refresh: boolean } | null {
  const clock = beijingClock(now);
  // `HH:mm` 为零填充格式，可以直接按字符串比较，取当前时间之前最近的固定时刻。
  let dueTime: string | null = null;
  for (const time of schedule) {
    if (time <= clock.timeKey && (dueTime === null || time > dueTime)) {
      dueTime = time;
    }
  }
  if (dueTime === null) {
    return null;
  }
  const slot = `${clock.dateKey} ${dueTime}`;
  if (slot === handledSlot) {
    return null;
  }
  const refresh = !running && lastRefreshAt !== 0
    && now.getTime() - lastRefreshAt >= minGapMinute * 60000;
  return { slot, refresh };
}

export class RefreshRunner {
  private readonly config: AppConfig;
  private readonly deps: PipelineDeps;
  private readonly store: SnapshotStore;
  private running = false;
  private startedAt: string | null = null;
  private error: string | null = null;
  private generation = 0;
  private lastRefreshAt = 0;
  private handledSlot: string | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(config: AppConfig, store: SnapshotStore, deps: Omit<PipelineDeps, "config">) {
    this.config = config;
    this.store = store;
    this.deps = { ...deps, config };
  }

  trigger(now = new Date()): RefreshTicket {
    const current = this.store.current();
    if (this.running) {
      return { state: "running", startedAt: this.startedAt, generation: current?.generation ?? null };
    }
    if (current) {
      const ageMinute = (now.getTime() - Date.parse(current.generatedAt)) / 60000;
      if (ageMinute < this.config.refreshCooldownMinute) {
        return { state: "fresh", startedAt: null, generation: current.generation };
      }
    }
    this.start(now);
    return { state: "started", startedAt: this.startedAt, generation: current?.generation ?? null };
  }

  // 用户请求进入时，距上次刷新超过阈值就后台刷新。
  onRequest(now = new Date()): void {
    if (needRequestRefresh(this.lastRefreshAt, now.getTime(), this.running, this.config.refreshOnRequestAfterMinute)) {
      this.start(now);
    }
  }

  private start(now: Date): void {
    this.running = true;
    this.startedAt = now.toISOString();
    this.lastRefreshAt = now.getTime();
    this.error = null;
    void this.run(this.generation + 1);
  }

  private async run(nextGeneration: number): Promise<void> {
    try {
      const snapshot = await buildSnapshot(this.deps, nextGeneration);
      this.generation = snapshot.generation;
      this.store.replace(snapshot);
    } catch (cause) {
      this.error = cause instanceof Error ? cause.message : String(cause);
    } finally {
      this.running = false;
    }
  }

  async runInitial(): Promise<void> {
    const now = new Date();
    this.running = true;
    this.startedAt = now.toISOString();
    this.lastRefreshAt = now.getTime();
    try {
      const snapshot = await buildSnapshot(this.deps, 1);
      this.generation = snapshot.generation;
      this.store.replace(snapshot);
      this.error = null;
    } finally {
      this.running = false;
    }
  }

  // 每 10 分钟检查一次北京时间是否到达固定刷新时刻，同一时刻当天只处理一次。
  private scheduleTick(now: Date): void {
    const due = dueScheduledRefresh(
      this.config.refreshSchedule,
      this.handledSlot,
      now,
      this.lastRefreshAt,
      this.running,
      this.config.refreshScheduleMinGapMinute,
    );
    if (!due) {
      return;
    }
    this.handledSlot = due.slot;
    if (due.refresh) {
      this.start(now);
    }
  }

  schedule(): void {
    if (this.timer) {
      clearInterval(this.timer);
    }
    this.timer = setInterval(() => {
      this.scheduleTick(new Date());
    }, SCHEDULE_CHECK_INTERVAL_MS);
  }

  status(now = new Date()): RefreshStatus {
    const current = this.store.current();
    const generatedAt = current?.generatedAt ?? null;
    const stale = generatedAt === null
      ? true
      : (now.getTime() - Date.parse(generatedAt)) / 60000 >= this.config.staleAfterMinute;
    return {
      running: this.running,
      startedAt: this.startedAt,
      latestGeneration: current?.generation ?? null,
      generatedAt,
      stale,
      error: this.error,
    };
  }
}
