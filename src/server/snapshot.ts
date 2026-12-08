import type { Snapshot } from "../shared/model.js";

export class SnapshotStore {
  currentSnapshot: Snapshot | null = null;
  private readonly history = new Map<number, Snapshot>();
  private readonly retainMinute: number;

  constructor(retainMinute: number) {
    this.retainMinute = retainMinute;
  }

  current(): Snapshot | null {
    return this.currentSnapshot;
  }

  replace(snapshot: Snapshot): void {
    this.currentSnapshot = snapshot;
    this.history.set(snapshot.generation, snapshot);
    this.prune(Date.now());
  }

  get(generation: number): Snapshot | undefined {
    return this.history.get(generation);
  }

  prune(nowMs: number): void {
    const deadline = nowMs - this.retainMinute * 60 * 1000;
    for (const [generation, snapshot] of this.history) {
      if (snapshot === this.currentSnapshot) {
        continue;
      }
      if (Date.parse(snapshot.generatedAt) < deadline) {
        this.history.delete(generation);
      }
    }
  }
}
