// 시청 구간 계산. 서버(save_progress)와 같은 규칙: 겹친 구간은 한 번만, 장면별 90% 이상이면 인정.
// 화면에 바로 보여 주기 위한 계산이고, 최종 판정은 서버가 한다 (연습 모드에서는 이 계산이 서버 역할).

export const DONE_RATIO = 0.9;
const GAP = 0.3;

const r2 = (x) => Math.round(x * 100) / 100;

export function mergeRanges(ranges) {
  const list = ranges.filter((r) => r[1] > r[0]).map((r) => [r[0], r[1]]).sort((a, b) => a[0] - b[0]);
  const out = [];
  for (const [s, e] of list) {
    const last = out[out.length - 1];
    if (last && s <= last[1] + GAP) last[1] = Math.max(last[1], e);
    else out.push([s, e]);
  }
  return out.map(([s, e]) => [r2(s), r2(e)]);
}

export function clipToScene(ranges, scene) {
  const a = scene.start, b = scene.start + scene.dur;
  return ranges
    .filter(([s, e]) => e > a && s < b)
    .map(([s, e]) => [Math.max(s, a), Math.min(e, b)]);
}

export const covered = (ranges) => ranges.reduce((sum, [s, e]) => sum + (e - s), 0);

export function sceneAt(scenes, t) {
  for (let i = scenes.length - 1; i >= 0; i--) if (t >= scenes[i].start - 0.01) return scenes[i];
  return scenes[0];
}

// prev: { resumeAt, maxReached, completedAt, scenes: { "1": { ranges, done } } }
export function applyRanges(scenes, duration, prev, newRanges, position) {
  const next = { resumeAt: prev.resumeAt, maxReached: prev.maxReached, completedAt: prev.completedAt, scenes: {} };
  for (const sc of scenes) {
    const old = prev.scenes[sc.n] || { ranges: [], done: false };
    const ranges = mergeRanges([...old.ranges, ...clipToScene(newRanges, sc)]);
    next.scenes[sc.n] = { ranges, done: old.done || covered(ranges) >= DONE_RATIO * sc.dur };
  }
  const maxEnd = newRanges.reduce((m, r) => Math.max(m, r[1]), 0);
  next.maxReached = Math.max(prev.maxReached || 0, Math.min(maxEnd, duration));
  next.resumeAt = Math.min(Math.max(position || 0, 0), duration);
  if (!next.completedAt && scenes.every((sc) => next.scenes[sc.n].done)) next.completedAt = new Date().toISOString();
  return next;
}

export function doneCount(scenes, state) {
  return scenes.filter((sc) => state.scenes[sc.n]?.done).length;
}

export function watchedRatio(scenes, duration, state) {
  if (!duration) return 0;
  const total = scenes.reduce((sum, sc) => sum + covered(state.scenes[sc.n]?.ranges || []), 0);
  return Math.min(1, total / duration);
}

export function fmt(t) {
  t = Math.max(0, Math.floor(t || 0));
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`;
}

export const pad2 = (n) => String(n).padStart(2, "0");
