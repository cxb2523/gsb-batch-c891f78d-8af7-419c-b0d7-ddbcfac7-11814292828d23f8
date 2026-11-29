// 子午流注：十二时辰 ↔ 当令经脉
//
// 十二时辰每两小时一换，子时跨越午夜（23:00–01:00）。这里集中定义映射与
// “当前当令状态”的单一可刷新来源，避免 UI、罗盘与点击跳转各自读取系统时间。
//
// 该模块不依赖 DOM / Three.js，便于在 Node 中离线测试。

export const SHICHEN_CYCLE = Object.freeze([
  Object.freeze({branchIdx: 0, branch: '子', shichen: '子时', meridian: '足少阳胆经'}),
  Object.freeze({branchIdx: 1, branch: '丑', shichen: '丑时', meridian: '足厥阴肝经'}),
  Object.freeze({branchIdx: 2, branch: '寅', shichen: '寅时', meridian: '手太阴肺经'}),
  Object.freeze({branchIdx: 3, branch: '卯', shichen: '卯时', meridian: '手阳明大肠经'}),
  Object.freeze({branchIdx: 4, branch: '辰', shichen: '辰时', meridian: '足阳明胃经'}),
  Object.freeze({branchIdx: 5, branch: '巳', shichen: '巳时', meridian: '足太阴脾经'}),
  Object.freeze({branchIdx: 6, branch: '午', shichen: '午时', meridian: '手少阴心经'}),
  Object.freeze({branchIdx: 7, branch: '未', shichen: '未时', meridian: '手太阳小肠经'}),
  Object.freeze({branchIdx: 8, branch: '申', shichen: '申时', meridian: '足太阳膀胱经'}),
  Object.freeze({branchIdx: 9, branch: '酉', shichen: '酉时', meridian: '足少阴肾经'}),
  Object.freeze({branchIdx: 10, branch: '戌', shichen: '戌时', meridian: '手厥阴心包经'}),
  Object.freeze({branchIdx: 11, branch: '亥', shichen: '亥时', meridian: '手少阳三焦经'})
]);

// 子时以 23:00 为起点；每个时辰覆盖两个整点小时。
export const SHICHEN_SPAN_HOURS = 2;

function normalizeHour(hour) {
  const h = Number(hour);
  if (!Number.isFinite(h)) return 0;
  return ((h % 24) + 24) % 24;
}

/**
 * 由 0–24 的小时数（可含小数）推算当令时辰。
 * 23:00 与 01:00 均落在边界上：23:00 → 子时（胆经），01:00 → 丑时（肝经）。
 */
export function shichenFromHour(hour) {
  const h = normalizeHour(hour);
  const branchIdx = Math.floor(((h + 1) % 24) / SHICHEN_SPAN_HOURS);
  const entry = SHICHEN_CYCLE[branchIdx];
  return {
    ...entry,
    hour: h,
    startHour: (entry.branchIdx * SHICHEN_SPAN_HOURS + 23) % 24,
    endHour: (entry.branchIdx * SHICHEN_SPAN_HOURS + 1) % 24
  };
}

/** 由 Date（本地时间）推算当令时辰。 */
export function shichenFromDate(date = new Date()) {
  const hour = date.getHours() + date.getMinutes() / 60 + date.getSeconds() / 3600 + date.getMilliseconds() / 3600000;
  return shichenFromHour(hour);
}

/** 距离下一个时辰边界（奇数整点）的毫秒数，至少为 0。 */
export function msUntilNextShichen(date = new Date()) {
  const cycleMs = 12 * SHICHEN_SPAN_HOURS * 3600000;
  const msOfDay = date.getHours() * 3600000 + date.getMinutes() * 60000 + date.getSeconds() * 1000 + date.getMilliseconds();
  const intoCycle = ((msOfDay - 23 * 3600000) % cycleMs + cycleMs) % cycleMs;
  return SHICHEN_SPAN_HOURS * 3600000 - (intoCycle % (SHICHEN_SPAN_HOURS * 3600000));
}

/** 胶囊文本、罗盘高亮扇区与点击目标均由同一快照派生。 */
export function describeShichen(snapshot) {
  return {
    capsuleText: `${snapshot.shichen}当令 · ${snapshot.meridian}`,
    highlightBranch: snapshot.branchIdx,
    clickMeridian: snapshot.meridian,
    shichen: snapshot.shichen,
    meridian: snapshot.meridian,
    branchIdx: snapshot.branchIdx
  };
}

/**
 * 可注入时间源的当令状态存储。refresh() 每次读取一次时间；同一时辰内重复
 * 刷新返回 changed=false，调用方据此跳过纹理重建，避免重复分配显存。
 */
export function createShichenStore({now = () => new Date()} = {}) {
  let snapshot = null;
  return {
    refresh() {
      const next = shichenFromDate(now());
      const changed = !snapshot || snapshot.branchIdx !== next.branchIdx || snapshot.meridian !== next.meridian;
      if (changed) snapshot = next;
      return {snapshot, changed};
    },
    peek() {
      return snapshot;
    }
  };
}

/**
 * 定时刷新器：启动时立即刷新一次，此后在下一个时辰边界或 maxIntervalMs
 * （取较小者）后再次刷新。页面挂起后恢复时，调用方还应绑定 visibility /
 * focus / pageshow 事件主动触发 refresh。
 */
export function createShichenWatcher({  onRefresh = () => {},
  now = () => new Date(),
  setTimer = (fn, ms) => setTimeout(fn, ms),
  clearTimer = id => clearTimeout(id),
  maxIntervalMs = 60000
} = {}) {
  let timer = null;
  let running = false;

  function runTick() {
    timer = null;
    if (!running) return;
    onRefresh();
    schedule();
  }

  function schedule() {
    if (!running) return;
    const delay = Math.max(1000, Math.min(maxIntervalMs, msUntilNextShichen(now())));
    timer = setTimer(runTick, delay);
  }

  return {
    start() {
      if (running) return;
      running = true;
      onRefresh();
      schedule();
    },
    stop() {
      running = false;
      if (timer !== null) {
        clearTimer(timer);
        timer = null;
      }
    },
    tick() {
      if (running) runTick();
    },
    get running() {
      return running;
    }
  };
}

/**
 * 当令状态协调器：把可注入时间源、当令存储、视图派生、罗盘与筛选/选穴回调
 * 串成单一刷新链路。每次 refresh 只读取一次时间；视图（胶囊文本、高亮索引、
 * 点击目标）与副作用都由同一快照派生。
 *
 * options:
 *  - now: 时间源（测试可注入）
 *  - setChannelFilter(meridian, source): source 为 'shichen' 表示跟随当令
 *  - selectFirstModeled(meridian): 选中该经首个 3D 穴位，返回是否命中
 *  - compass: 具有 setActiveBranch(idx) 的罗盘句柄（可空）
 *  - onView(view, snapshot): 渲染胶囊等 UI
 */
export function createShichenController({
  now = () => new Date(),
  setChannelFilter = () => {},
  selectFirstModeled = () => false,
  compass = null,
  onView = () => {}
} = {}) {
  const store = createShichenStore({now});
  let followsFilter = false;
  let view = null;

  function broadcast(snapshot) {
    view = describeShichen(snapshot);
    compass?.setActiveBranch(snapshot.branchIdx);
    onView(view, snapshot);
    return view;
  }

  return {
    /** 刷新一次；reselect=true 时（点击胶囊）始终跳到最新当令经脉与首个 3D 穴位。 */
    refresh({reselect = false} = {}) {
      const {snapshot} = store.refresh();
      broadcast(snapshot);
      if (reselect) {
        setChannelFilter(snapshot.meridian, 'shichen');
        selectFirstModeled(snapshot.meridian);
      }
      return view;
    },
    /** 边界/恢复触发的静默刷新：只有用户选择跟随时才同步筛选。 */
    refreshIfFollowing() {
      const {snapshot} = store.refresh();
      broadcast(snapshot);
      if (followsFilter) setChannelFilter(snapshot.meridian, 'shichen');
      return view;
    },
    /** 点击胶囊：跳转到最新当令经脉，并进入跟随。 */
    followCurrent() {
      followsFilter = true;
      return this.refresh({reselect: true});
    },
    /** 用户手动切换经脉筛选：停止跟随时辰。 */
    noteManualFilter() {
      followsFilter = false;
    },
    get view() {
      return view;
    },
    get followsFilter() {
      return followsFilter;
    }
  };
}

