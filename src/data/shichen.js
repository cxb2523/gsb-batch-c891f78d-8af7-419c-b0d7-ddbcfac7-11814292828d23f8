/**
 * 子午流注：十二时辰与十二正经当令经脉的唯一时间来源。
 *
 * 页面上的胶囊文本、脚下罗盘高亮扇区以及胶囊点击后的筛选跳转都从
 * 这里的同一份计算结果派生，避免各处自行读取系统时间造成状态漂移。
 */

// 以「子时」为起点的十二时辰当令顺序。索引同时用作罗盘扇区索引。
export const SHICHEN_ORDER = Object.freeze([
  Object.freeze({branch: '子', shichen: '子时', meridian: '足少阳胆经'}),
  Object.freeze({branch: '丑', shichen: '丑时', meridian: '足厥阴肝经'}),
  Object.freeze({branch: '寅', shichen: '寅时', meridian: '手太阴肺经'}),
  Object.freeze({branch: '卯', shichen: '卯时', meridian: '手阳明大肠经'}),
  Object.freeze({branch: '辰', shichen: '辰时', meridian: '足阳明胃经'}),
  Object.freeze({branch: '巳', shichen: '巳时', meridian: '足太阴脾经'}),
  Object.freeze({branch: '午', shichen: '午时', meridian: '手少阴心经'}),
  Object.freeze({branch: '未', shichen: '未时', meridian: '手太阳小肠经'}),
  Object.freeze({branch: '申', shichen: '申时', meridian: '足太阳膀胱经'}),
  Object.freeze({branch: '酉', shichen: '酉时', meridian: '足少阴肾经'}),
  Object.freeze({branch: '戌', shichen: '戌时', meridian: '手厥阴心包经'}),
  Object.freeze({branch: '亥', shichen: '亥时', meridian: '手少阳三焦经'})
]);

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

function asDate(value) {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? new Date() : value;
  if (typeof value === 'number' || typeof value === 'string') {
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? new Date() : parsed;
  }
  return new Date();
}

/**
 * 由某个时刻推算当令时辰与经脉。
 * 子时 23:00–01:00、丑时 01:00–03:00，以此类推。
 * @param {Date|number|string} [value] 可注入的时间源，缺省为当前系统时间
 */
export function resolveShichen(value = new Date()) {
  const date = asDate(value);
  const hour = date.getHours();
  const branchIdx = Math.floor(((hour + 1) % 24) / 2);
  const segment = SHICHEN_ORDER[branchIdx];
  return Object.freeze({
    branchIdx,
    branch: segment.branch,
    shichen: segment.shichen,
    meridian: segment.meridian,
    label: `${segment.shichen}当令 · ${segment.meridian}`
  });
}

/**
 * 把一次计算结果投影为界面所需的三个派生值。
 * 胶囊文本、罗盘高亮索引、点击跳转目标全部取自同一份快照。
 */
export function shichenSnapshot(state) {
  return Object.freeze({
    text: state.label,
    branch: state.branch,
    shichen: state.shichen,
    meridian: state.meridian,
    compassBranchIdx: state.branchIdx
  });
}

/**
 * 距离下一个时辰边界（单数整点：01:00、03:00 … 23:00）的毫秒数。
 * 用于精确安排刷新定时器，并兼容跨日与页面长时间挂起后补算。
 */
export function msUntilNextShichenBoundary(value = new Date()) {
  const date = asDate(value);
  const msIntoDay =
    ((date.getHours() * 60 + date.getMinutes()) * 60 + date.getSeconds()) * 1000 +
    date.getMilliseconds();
  for (let hour = 1; hour < 24; hour += 2) {
    const boundary = hour * HOUR_MS;
    if (boundary > msIntoDay) return boundary - msIntoDay;
  }
  // 23:00 之后的下一个边界是次日 01:00。
  return DAY_MS - msIntoDay + HOUR_MS;
}

/**
 * 可注入时间源的当令状态时钟。
 * 同一时辰内重复 refresh() 返回 changed=false，界面据此跳过纹理重建与筛选覆盖。
 * @param {{now?: () => (Date|number|string)}} [options]
 */
export function createShichenClock({now = () => new Date()} = {}) {
  let state = resolveShichen(now());
  let revision = 0;

  return {
    get current() {
      return state;
    },
    get revision() {
      return revision;
    },
    refresh() {
      const next = resolveShichen(now());
      const changed = next.branchIdx !== state.branchIdx;
      if (changed) {
        state = next;
        revision += 1;
      }
      return {state, changed, revision};
    },
    nextBoundaryDelay() {
      return msUntilNextShichenBoundary(now());
    }
  };
}

/**
 * 当令刷新控制器：把「时辰计算 → 胶囊快照 → 罗盘索引 → 筛选/点击目标」
 * 编排为一次原子刷新。手动筛选标记与时间源都可注入，便于离线测试。
 */
export function createShichenController({now = () => new Date(), initialFilter = '全部'} = {}) {
  const clock = createShichenClock({now});
  let snapshot = shichenSnapshot(clock.current);
  let filter = initialFilter;
  let manual = false;

  return {
    get snapshot() {
      return snapshot;
    },
    get filter() {
      return filter;
    },
    get manual() {
      return manual;
    },
    get clock() {
      return clock;
    },
    /**
     * 重新读取时间源；同一时辰内返回 changed=false 且不产生任何变更。
     * 用户手动切换过筛选时保留其选择；否则筛选跟随当令经脉。
     */
    refresh() {
      const {changed} = clock.refresh();
      if (!changed) return {changed: false, snapshot, filter};
      snapshot = shichenSnapshot(clock.current);
      if (!manual) filter = snapshot.meridian;
      return {changed: true, snapshot, filter};
    },
    /** 用户手动切换经脉筛选，之后的时间刷新不得覆盖。 */
    applyManualFilter(value) {
      filter = value;
      manual = true;
    },
    /**
     * 胶囊点击：先刷新到最新时辰，再把筛选与点击目标锁定为同一份快照的经脉，
     * 并恢复「跟随当令经脉」状态。
     * 返回的 filter / targetMeridian / compassBranchIdx 与 snapshot 完全一致。
     */
    click() {
      this.refresh();
      filter = snapshot.meridian;
      manual = false;
      return {
        snapshot,
        filter,
        targetMeridian: snapshot.meridian,
        compassBranchIdx: snapshot.compassBranchIdx
      };
    }
  };
}
