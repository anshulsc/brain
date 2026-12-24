import type { ProgressRingTone } from '@/components/icons/AgentIcons';
import type { OrchRunDetail, OrchTask } from '@/core/desktop/orchestrationBridge';

export interface RunProgressStats {
  total: number;
  completed: number;
  running: number;
  waitingGate: number;
  failed: number;
  queued: number;
  percent: number;
  tone: ProgressRingTone;
}

export function computeRunProgress(detail: OrchRunDetail): RunProgressStats {
  const total = detail.tasks.length;
  let completed = 0;
  let running = 0;
  let waitingGate = 0;
  let failed = 0;
  let queued = 0;

  for (const task of detail.tasks) {
    const disp = detail.dispatches.findLast((d) => d.taskId === task.id);
    const status = disp?.status ?? task.status;
    if (status === 'completed' || status === 'settled') completed += 1;
    else if (status === 'failed') failed += 1;
    else if (status === 'blocked' || status === 'waiting_gate') waitingGate += 1;
    else if (status === 'running' || status === 'starting' || status === 'dispatched') running += 1;
    else queued += 1;
  }

  const pendingGates = detail.gates.filter((g) => g.status === 'pending').length;
  const effectiveWaiting = Math.max(waitingGate, pendingGates > 0 ? 1 : 0);

  // Give running workers a slight visual credit so a 1-task active run shows motion instead of 0%.
  const weighted = completed + running * 0.35;
  const percent = total === 0 ? 0 : Math.min(100, Math.round((weighted / total) * 100));
  const tone: ProgressRingTone =
    failed > 0
      ? 'failed'
      : effectiveWaiting > 0
        ? 'attention'
        : completed === total && total > 0
          ? 'done'
          : 'working';

  return {
    total,
    completed,
    running,
    waitingGate: effectiveWaiting,
    failed,
    queued,
    percent: completed === total && total > 0 ? 100 : percent,
    tone,
  };
}

export interface DagNodeBox {
  task: OrchTask;
  layer: number;
  row: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DagEdgeCurve {
  id: string;
  from: string;
  to: string;
  path: string;
  state: 'done' | 'active' | 'idle';
}

export interface DagLayout {
  nodes: DagNodeBox[];
  edges: DagEdgeCurve[];
  width: number;
  height: number;
}

const NODE_W = 168;
const NODE_H = 56;
const GAP_X = 44;
const GAP_Y = 16;
const PAD = 12;

export function computeDagLayout(
  tasks: readonly OrchTask[],
  statusByTaskId?: Readonly<Record<string, string>>,
): DagLayout {
  if (tasks.length === 0) return { nodes: [], edges: [], width: 0, height: 0 };

  const taskMap = new Map(tasks.map((t) => [t.id, t]));
  const memo = new Map<string, number>();

  const depthOf = (id: string, trail: Set<string>): number => {
    const cached = memo.get(id);
    if (cached !== undefined) return cached;
    if (trail.has(id)) return 0;
    const task = taskMap.get(id);
    if (!task || task.deps.length === 0) {
      memo.set(id, 0);
      return 0;
    }
    const nextTrail = new Set(trail);
    nextTrail.add(id);
    let maxDep = 0;
    for (const dep of task.deps) {
      if (taskMap.has(dep)) maxDep = Math.max(maxDep, depthOf(dep, nextTrail) + 1);
    }
    memo.set(id, maxDep);
    return maxDep;
  };

  const columns = new Map<number, OrchTask[]>();
  for (const task of tasks) {
    const layer = depthOf(task.id, new Set());
    const col = columns.get(layer);
    if (col) col.push(task);
    else columns.set(layer, [task]);
  }

  const maxLayer = Math.max(...columns.keys());
  const maxRows = Math.max(...Array.from(columns.values(), (col) => col.length));
  const totalHeight = PAD * 2 + maxRows * NODE_H + Math.max(0, maxRows - 1) * GAP_Y;
  const totalWidth = PAD * 2 + (maxLayer + 1) * NODE_W + maxLayer * GAP_X;

  const nodes: DagNodeBox[] = [];
  const boxById = new Map<string, DagNodeBox>();

  for (let layer = 0; layer <= maxLayer; layer += 1) {
    const col = columns.get(layer) ?? [];
    const colHeight = col.length * NODE_H + Math.max(0, col.length - 1) * GAP_Y;
    const offsetY = Math.round((totalHeight - colHeight) / 2);
    col.forEach((task, row) => {
      const box: DagNodeBox = {
        task,
        layer,
        row,
        x: PAD + layer * (NODE_W + GAP_X),
        y: offsetY + row * (NODE_H + GAP_Y),
        width: NODE_W,
        height: NODE_H,
      };
      nodes.push(box);
      boxById.set(task.id, box);
    });
  }

  const edges: DagEdgeCurve[] = [];
  for (const task of tasks) {
    const target = boxById.get(task.id);
    if (!target) continue;
    for (const depId of task.deps) {
      const source = boxById.get(depId);
      if (!source) continue;
      const sx = source.x + source.width;
      const sy = source.y + source.height / 2;
      const tx = target.x;
      const ty = target.y + target.height / 2;
      const midX = Math.round((sx + tx) / 2);
      const path = `M ${String(sx)} ${String(sy)} C ${String(midX)} ${String(sy)}, ${String(midX)} ${String(ty)}, ${String(tx)} ${String(ty)}`;
      const srcStatus = statusByTaskId?.[depId] ?? source.task.status;
      const dstStatus = statusByTaskId?.[task.id] ?? task.status;
      const state: DagEdgeCurve['state'] =
        srcStatus === 'completed' || srcStatus === 'settled'
          ? dstStatus === 'running' || dstStatus === 'starting' || dstStatus === 'dispatched'
            ? 'active'
            : 'done'
          : 'idle';
      edges.push({ id: `${depId}->${task.id}`, from: depId, to: task.id, path, state });
    }
  }

  return { nodes, edges, width: totalWidth, height: totalHeight };
}
