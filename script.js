/* ═══════════════ 数据层（SQLite API，本机 / 服务器统一）═══════════════ */
const WORKBENCH_ID = 'junior-magic-reward-academy-class1';
const DB_VERSION = 2;
const STORES = ['students','groups','records','shop','redeems','prizes','draws','wishes','rounds','meta'];

const ROSTER = [
  {g:'第1组', names:['钟佳雯','杨凯迪','肖景元','王晓彬','邓天佑']},
  {g:'第2组', names:['朱晟睿','孙晟睿','李书瑶','胡腾','黄楚仪']},
  {g:'第3组', names:['薛媛','杨志森','夏庭懿','耿雨晨','王梓铭']},
  {g:'第4组', names:['徐梓恒','彭诗涵','刘馨雅','万恩铭','谢晨晖']},
  {g:'第5组', names:['柳丁懿','蔡云钰','陈可心','黄洛曦','李睿麒']},
  {g:'第6组', names:['杨圳轩','朱子淇','乔子宸','王紫涵','徐子依']}
];
const SOLO_NAMES = ['邵恩泽','邓恺','何家霖','樊君宇'];

const data = {students:[],groups:[],records:[],shop:[],redeems:[],prizes:[],draws:[],wishes:[],rounds:[],meta:[]};
let apiReady = false;
let apiWritePromise = Promise.resolve();
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2,7);
const $  = s => document.querySelector(s);
const $$ = s => Array.prototype.slice.call(document.querySelectorAll(s));
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

/* 分值统一按 0.1 分保存；SQLite 后端实际以整数 tenths 存储，彻底避免浮点误差 */
const r1 = n => {
  const v = Number(n);
  if(!isFinite(v)) return 0;
  return Math.round((v + (v >= 0 ? 1e-9 : -1e-9)) * 10) / 10;
};
const fmtPts = n => { const v = r1(n); return Number.isInteger(v) ? String(v) : v.toFixed(1); };
const parsePts = v => {
  const s = String(v == null ? '' : v).trim();
  if(!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(s)) return NaN;
  return r1(Number(s));
};
const sum = (arr, f) => r1(arr.reduce((a,b) => a + (Number(f(b)) || 0), 0));

async function apiJSON(path, options){
  const opts = Object.assign({headers:{'Content-Type':'application/json'}}, options || {});
  const res = await fetch(path, opts);
  let body = null;
  try{ body = await res.json(); }catch(e){}
  if(!res.ok || !body || body.ok === false){
    const err = new Error((body && body.error) || ('API 请求失败：' + res.status));
    err.status = res.status;
    err.path = path;
    throw err;
  }
  return body;
}
function normalizeTables(tables){
  const out = Object.assign({}, tables || {});
  const fromTenths = v => {
    const n = Number(v);
    if(!Number.isFinite(n)) return 0;
    return n / 10;
  };
  out.records = (out.records || []).map(r => {
    const x = Object.assign({}, r);
    if(x.delta == null && x.delta_tenths != null) x.delta = fromTenths(x.delta_tenths);
    return x;
  });
  out.shop = (out.shop || []).map(r => {
    const x = Object.assign({}, r);
    if(x.cost == null && x.cost_tenths != null) x.cost = fromTenths(x.cost_tenths);
    return x;
  });
  out.redeems = (out.redeems || []).map(r => {
    const x = Object.assign({}, r);
    if(x.cost == null && x.cost_tenths != null) x.cost = fromTenths(x.cost_tenths);
    return x;
  });
  out.prizes = (out.prizes || []).map(r => {
    const x = Object.assign({}, r);
    if(x.cost == null && x.cost_tenths != null) x.cost = fromTenths(x.cost_tenths);
    if(x.honor == null && x.honor_tenths != null) x.honor = fromTenths(x.honor_tenths);
    return x;
  });
  out.draws = (out.draws || []).map(r => {
    const x = Object.assign({}, r);
    if(x.cost == null && x.cost_tenths != null) x.cost = fromTenths(x.cost_tenths);
    if(x.honor == null && x.honor_tenths != null) x.honor = fromTenths(x.honor_tenths);
    return x;
  });
  out.rounds = (out.rounds || []).map(r => {
    const x = Object.assign({}, r);
    if(Array.isArray(x.snapshot)) x.snapshot = x.snapshot.map(s => {
      const y = Object.assign({}, s);
      if(y.pts == null && y.pts_tenths != null) y.pts = fromTenths(y.pts_tenths);
      return y;
    });
    return x;
  });
  return out;
}

async function apiState(){
  const out = await apiJSON('/api/state');
  return out.tables;
}
async function bootstrapAPI(legacyTables){
  const out = await apiJSON('/api/bootstrap', {
    method:'POST',
    body:JSON.stringify({workbenchId:WORKBENCH_ID, dbVersion:DB_VERSION, tables:legacyTables || {}})
  });
  return out.tables;
}

/* 只写发生变化的记录；服务端每批写入使用一个 SQLite 事务 */
const pending = new Map();
let saveTimer = null;
let saveError = null;
function setStatus(state){
  const el = $('#saveStatus'), t = $('#saveText');
  if(!el) return;
  el.className = 'save-status ' + (state === 'unsaved' ? 's-unsaved' : state === 'saving' ? 's-saving' : 's-saved');
  t.textContent = state === 'unsaved' ? '修改未保存' : state === 'saving' ? '保存中…' : '修改已保存';
  if(!el.dataset.retryBound){
    el.dataset.retryBound = '1';
    el.title = '点击此处重试保存未保存的修改';
    el.style.cursor = 'pointer';
    el.addEventListener('click', () => {
      if(pending.size){
        clearTimeout(saveTimer);
        saveError = null;
        scheduleFlush();
      }
    });
  }
}
function queuePut(store, value){
  if(READONLY) return;
  pending.set(store + ':' + (value.id || value.sid), {store, value, del:false});
  scheduleFlush();
}
function queueDel(store, key){
  if(READONLY) return;
  pending.set(store + ':' + key, {store, key, del:true});
  scheduleFlush();
}
function scheduleFlush(){
  setStatus('unsaved');
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flush, 300);
}
function flush(){
  if(!pending.size || !apiReady) return apiWritePromise;
  const items = Array.from(pending.values());
  pending.clear();
  const operations = items.map(it => it.del
    ? {op:'delete', store:it.store, key:it.key}
    : {op:'put', store:it.store, value:it.value});
  apiWritePromise = apiWritePromise.then(async () => {
    let failed = false;
    setStatus('saving');
    try{
      await apiJSON('/api/batch', {method:'POST', body:JSON.stringify({operations})});
      saveError = null;
      setStatus('saved');
      try{ localStorage.setItem('twb:' + WORKBENCH_ID + ':lastSaved', new Date().toISOString()); }catch(e){}
    }catch(e){
      failed = true;
      saveError = e;
      setStatus('unsaved');
      /* 放回队列，避免网络瞬断造成静默丢数据 */
      operations.forEach(op => {
        const key = op.store + ':' + (op.key || (op.value && (op.value.id || op.value.sid)));
        pending.set(key, op.op === 'delete'
          ? {store:op.store, key:op.key, del:true}
          : {store:op.store, value:op.value, del:false});
      });
      const status = Number(e && e.status) || 0;
      if(status === 401){
        toast('[E-AUTH-002] 保存失败：班主任登录已过期或尚未登录。请重新登录班主任模式，再重试保存。', 'err', 5000);
      }else if(status === 403){
        toast('[E-AUTH-003] 保存失败：当前会话没有操作权限。请退出后重新登录；若仍失败，请联系管理员检查权限。', 'err', 5000);
      }else if(status === 413){
        toast('[E-SERVER-004] 保存请求太大，服务器拒绝了这批修改。请减少一次操作的记录数量后重试。', 'err', 5000);
      }else if(status >= 500){
        toast('[E-SERVER-003] 服务器内部错误，修改尚未保存。请稍后重试；若持续发生，请联系管理员检查 Python 服务日志。', 'err', 5000);
      }else if(status === 400 || status === 409){
        toast('[E-SERVER-005] 服务器拒绝了这批修改：' + (e.message || '数据格式或记录冲突') + '。请检查输入；若输入无误，请报告此错误代码。', 'err', 5000);
      }else if(status === 429){
        toast('[E-AUTH-004] 请求过于频繁。请稍等片刻再试。', 'err', 5000);
      }else{
        toast('[E-SERVER-002] 无法连接保存 API，修改尚未保存。请检查网络和 Python 服务是否运行，再点击重试或重新操作。', 'err', 5000);
      }
    }
    /* Do not hammer the server after a failure. Keep queued edits and retry on click or next edit. */
    if(pending.size && !failed) scheduleFlush();
  });
  return apiWritePromise;
}
function upsert(store, obj, keyField){
  const kf = keyField || 'id';
  const arr = data[store];
  const i = arr.findIndex(x => x[kf] === obj[kf]);
  if(i >= 0) arr[i] = Object.assign({}, arr[i], obj); else arr.push(obj);
  queuePut(store, obj);
}
function dropEntity(store, key, keyField){
  const kf = keyField || 'id';
  data[store] = data[store].filter(x => x[kf] !== key);
  queueDel(store, key);
}

/* ═══════════════ 领域模型助手 ═══════════════ */
const settings = () => data.meta.find(m => m.id === 'settings');
const activeRound = () => data.rounds.find(r => r.status === 'active') || data.rounds[0];
const stud = sid => data.students.find(s => s.sid === sid);
const grp  = gid => data.groups.find(g => g.id === gid);
const members = gid => data.students.filter(s => s.groupId === gid);
const teams  = () => data.groups.filter(g => g.type === 'team');
const solos  = () => data.groups.filter(g => g.type === 'solo');
const ungrouped = () => data.students.filter(s => !s.groupId || !grp(s.groupId));

/* ── 积分模型（2026-09 重构）─────────────────────────────
   两条独立的账：
   ① 个人分 personal —— 记在「个人名义」下，带 roundId，**每个周期从零开始**。
      小组分不再单独记录，而是 = 本周期组内所有学生个人分之和（见 cyclePts）。
   ② 金币 honor —— 即原来的「累积荣誉积分」，**永不清零**，存在背包里，用来兑换礼物。
   积分操作台上仍然保留「整组一键」：点一次等于给组内每人各记一份个人分，
   小组总分自然一起涨，符合「小组分来自个人分」的模型。 */

/* 本轮小组分 = 组内每个学生本轮个人分之和（学生调组后积分自动跟随学生迁移） */
function cyclePts(gid, roundId){
  const rid = roundId || (activeRound() ? activeRound().id : '');
  if(!rid) return 0;
  return sum(data.students.filter(s => s.groupId === gid), s => cycleOfStudent(s.sid, rid));
}
/* 某学生本轮的个人分（每个周期从零开始） */
const cycleOfStudent = (sid, roundId) => {
  const ar = activeRound();
  const rid = roundId || (ar ? ar.id : '');
  if(!rid) return 0;
  return sum(data.records.filter(r => r.kind === 'score' && r.dim === 'personal' && r.sid === sid && r.roundId === rid), r => r.delta);
};
/* 金币：永不清零，用于背包兑换 */
const honorOf = sid => sum(data.records.filter(r => r.kind === 'score' && r.dim === 'honor' && r.sid === sid), r => r.delta);
const honorEarned = sid => sum(data.records.filter(r => r.kind === 'score' && r.dim === 'honor' && r.sid === sid && r.delta > 0), r => r.delta);
/* 个人分 = 本轮个人分（保留旧名，避免大面积改动；语义已变为按轮次） */
const personalOf = (sid, roundId) => cycleOfStudent(sid, roundId);
/* 个人分累计（跨轮次的历史总和，仅用于「自始至今」类统计） */
const personalAll = sid => sum(data.records.filter(r => r.kind === 'score' && r.dim === 'personal' && r.sid === sid), r => r.delta);

function roundStandings(round, type){
  if(!round) return [];
  if(round.status !== 'active' && round.snapshot){
    const snap = round.snapshot.filter(x => x.type === type);
    if(snap.length) return snap.map(x => ({gid:x.gid, name:x.name, pts:r1(x.pts), type:x.type, archived:true}));
  }
  return data.groups.filter(g => g.type === type && !g.archived)
    .map(g => ({gid:g.id, name:g.name, pts:cyclePts(g.id, round.id), type:g.type}))
    .sort((a,b) => b.pts - a.pts);
}
const rankList = (type, round) => roundStandings(round || activeRound(), type);
const personalRank = () => data.students.slice()
  .map(s => ({s, pts:personalOf(s.sid)}))
  .sort((a,b) => b.pts - a.pts);
const honorRank = () => data.students.slice()
  .map(s => ({s, pts:honorOf(s.sid)}))
  .sort((a,b) => b.pts - a.pts);

/* ═══════════════ 图标（全部内联 SVG 线性图标，禁止 emoji / 图标字体 / CDN）═══════════════ */
const I = {
  home:'<path d="M3 10.5 12 3l9 7.5"/><path d="M5 9.5V20h14V9.5"/><path d="M10 20v-6h4v6"/>',
  scale:'<path d="M12 3v18"/><path d="M6 7h12"/><path d="M6 7 3 14h6z"/><path d="M18 7l-3 7h6z"/>',
  users:'<path d="M16 20v-1.5a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4V20"/><circle cx="9" cy="7" r="3.6"/><path d="M22 20v-1.5a4 4 0 0 0-3-3.8"/><path d="M16 3.6a4 4 0 0 1 0 7.2"/>',
  trophy:'<path d="M8 4h8v5a4 4 0 0 1-8 0z"/><path d="M8 6H5a3 3 0 0 0 3 3"/><path d="M16 6h3a3 3 0 0 1-3 3"/><path d="M12 13v4"/><path d="M8.5 21h7"/><path d="M10 17h4l.8 4H9.2z"/>',
  gift:'<rect x="3" y="8" width="18" height="13" rx="2"/><path d="M3 12.5h18"/><path d="M12 8v13"/><path d="M12 8S11 3 8.6 3a2.2 2.2 0 0 0 0 5z"/><path d="M12 8s1-5 3.4-5a2.2 2.2 0 0 1 0 5z"/>',
  wheel:'<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="2.4"/><path d="M12 3v6.6M12 14.4V21M3 12h6.6M14.4 12H21M5.6 5.6l4.7 4.7M13.7 13.7l4.7 4.7M18.4 5.6l-4.7 4.7M10.3 13.7l-4.7 4.7"/>',
  wish:'<path d="M12 21s-7-4.6-7-9.6A4.4 4.4 0 0 1 12 8.4 4.4 4.4 0 0 1 19 11.4c0 5-7 9.6-7 9.6z"/>',
  archive:'<rect x="3" y="4" width="18" height="4.5" rx="1.5"/><path d="M5 8.5V19a1.5 1.5 0 0 0 1.5 1.5h11A1.5 1.5 0 0 0 19 19V8.5"/><path d="M9.5 13h5"/>',
  gear:'<circle cx="12" cy="12" r="3.2"/><path d="M19.4 15a1.6 1.6 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.6 1.6 0 0 0-2.7 1.1V21a2 2 0 1 1-4 0v-.1A1.6 1.6 0 0 0 7.5 19.4l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1A1.6 1.6 0 0 0 3.6 14H3.5a2 2 0 1 1 0-4h.1A1.6 1.6 0 0 0 5.1 8.5l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1A1.6 1.6 0 0 0 10.6 4.6V4.5a2 2 0 1 1 4 0v.1a1.6 1.6 0 0 0 2.7 1.1l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.6 1.6 0 0 0 1.1 2.7h.1a2 2 0 1 1 0 4h-.1a1.6 1.6 0 0 0-1.8.8z"/>',
  book:'<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 3H20v18H6.5A2.5 2.5 0 0 1 4 18.5v-13A2.5 2.5 0 0 1 6.5 3z"/>',
  plus:'<path d="M12 5v14M5 12h14"/>',
  minus:'<path d="M5 12h14"/>',
  edit:'<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>',
  eraser:'<path d="M19 20H8.5L3 14.5a1.8 1.8 0 0 1 0-2.6l7-7a1.8 1.8 0 0 1 2.6 0l6.6 6.6a1.8 1.8 0 0 1 0 2.6z"/><path d="M7 11l6 6"/><path d="M20 20h1"/>',
  keypad:'<rect x="4" y="3" width="16" height="18" rx="2"/><path d="M8 7h.01M12 7h.01M16 7h.01M8 11h.01M12 11h.01M16 11h.01M8 15h.01M12 15h.01M16 15h.01"/>',
  trash:'<path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6"/>',
  print:'<path d="M6 9V3h12v6"/><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><rect x="6" y="14" width="12" height="8"/>',
  file:'<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/><path d="M9 13h6M9 17h4"/>',
  upload:'<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="M7 9l5-5 5 5"/><path d="M12 4v12"/>',
  download:'<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="M7 11l5 5 5-5"/><path d="M12 16V4"/>',
  lock:'<rect x="4" y="10" width="16" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/>',
  search:'<circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/>',
  check:'<path d="M20 6 9 17l-5-5"/>',
  refresh:'<path d="M21 12a9 9 0 1 1-3-6.7"/><path d="M21 4v5h-5"/>',
  star:'<path d="M12 3v4.5M12 16.5V21M4.5 12H9M15 12h4.5M6.7 6.7l3.2 3.2M14.1 14.1l3.2 3.2M17.3 6.7l-3.2 3.2M9.9 14.1l-3.2 3.2"/>',
  sparkle:'<path d="M12 2.5l1.9 6.1 6.1 1.9-6.1 1.9L12 18.5l-1.9-6.1L4 10.5l6.1-1.9z"/>',
  owl:'<path d="M6.5 9.5a5.5 5.5 0 0 1 11 0v3.2a5.5 5.5 0 0 1-11 0z"/><circle cx="9.8" cy="10" r="2.3"/><circle cx="14.2" cy="10" r="2.3"/><path d="M12 12.4v2.2"/><path d="M10.4 16.6 12 15l1.6 1.6"/><path d="M6.6 7 5 4.2M17.4 7 19 4.2"/>',
  shield:'<path d="M12 3l7 2.8v6.1c0 4.2-2.9 7.4-7 9.1-4.1-1.7-7-4.9-7-9.1V5.8z"/>',
  moon:'<path d="M20 14.5A8.5 8.5 0 0 1 9.5 4 8.5 8.5 0 1 0 20 14.5z"/>',
  key:'<circle cx="8" cy="8" r="4.2"/><path d="M11 11l9 9"/><path d="M17 17l2-2 2 2-2 2z"/>',
  flask:'<path d="M9 3h6"/><path d="M10 3v5.5L5.2 17A2.4 2.4 0 0 0 7.4 20.5h9.2A2.4 2.4 0 0 0 18.8 17L14 8.5V3"/><path d="M7.2 14.5h9.6"/>',
  feather:'<path d="M20 4c-6 0-10 4-10 10v3l-3 3"/><path d="M20 4c0 6-4 10-10 10"/><path d="M13 11h4"/>',
  crown:'<path d="M3 8.5l4.2 3.2L12 4l4.8 7.7L21 8.5 19.3 19H4.7z"/><path d="M4.7 19h14.6"/>',
  scroll:'<path d="M7 3h9a2 2 0 0 1 2 2v13a2 2 0 0 0 2 2H8a2 2 0 0 1-2-2z"/><path d="M7 3a2 2 0 0 0-2 2v13"/><path d="M10 8h5M10 12h5"/>',
  camera:'<path d="M4 8h3l1.5-2h7L17 8h3a1.5 1.5 0 0 1 1.5 1.5V18A1.5 1.5 0 0 1 20 19.5H4A1.5 1.5 0 0 1 2.5 18V9.5A1.5 1.5 0 0 1 4 8z"/><circle cx="12" cy="13.5" r="3.4"/>',
  chart:'<path d="M3 21h18"/><path d="M6 21V11M11 21V5M16 21v-7M21 21V9"/>',
  clock:'<circle cx="12" cy="12" r="9"/><path d="M12 7v5.5l3.5 2"/>',
  coin:'<circle cx="12" cy="12" r="9"/><path d="M12 7.5v9"/><path d="M14.6 9.6A2.9 2.9 0 0 0 12 8.2c-1.6 0-2.8.9-2.8 2.1 0 2.8 5.6 1.4 5.6 4.2 0 1.2-1.2 2.1-2.8 2.1a2.9 2.9 0 0 1-2.6-1.4"/>',
  eye:'<path d="M2.5 12S6 6.5 12 6.5 21.5 12 21.5 12 18 17.5 12 17.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="2.8"/>'
};
const svg = (p, cls) => '<svg viewBox="0 0 24 24" class="' + (cls||'') + '">' + p + '</svg>';
/* 学院徽章（通用几何徽章，8 款；不使用任何受版权保护的校徽图案） */
const BADGES = { star:I.sparkle, moon:I.moon, book:I.book, feather:I.feather, key:I.key, flask:I.flask, owl:I.owl, crown:I.crown };
const BADGE_KEYS = Object.keys(BADGES);
const badgeSVG = key => svg('<g>' + I.shield + '</g><g transform="translate(12 11) scale(0.42) translate(-12 -12)">' + (BADGES[key]||I.sparkle) + '</g>');
const badgeIcon = key => BADGES[key] || I.sparkle;

/* ═══════════════ 通用 UI：模态框 / 确认 / 提示 ═══════════════ */
function openModal(title, html, size){
  $('#modalTitle').textContent = title;
  $('#modalBody').innerHTML = html;
  const box = $('#modalBox');
  box.className = 'modal' + (size ? ' modal-' + size : '');
  $('#mask').classList.remove('hidden');
  box.scrollTop = 0;
}
function closeModal(){ $('#mask').classList.add('hidden'); $('#modalBody').innerHTML = ''; }
/* 错误提示统一附带可检索的错误代码；成功/普通信息提示不加代码。 */
function toastErrorCode(msg){
  const s = String(msg || '').toLowerCase();
  if(/只读离线副本|readonly|read-only/.test(s)) return 'E-READONLY-001';
  if(/登录已过期|重新登录|teacher authentication|teacher password|invalid teacher password|current password/.test(s)) return 'E-AUTH-002';
  if(/没有操作权限|权限/.test(s)) return 'E-AUTH-003';
  if(/请求过于频繁|too many failed login/.test(s)) return 'E-AUTH-004';
  if(/登录失败|密码|班主任模式/.test(s)) return 'E-AUTH-001';
  if(/请求太大|payload|too large/.test(s)) return 'E-SERVER-004';
  if(/服务器内部错误|internal server error/.test(s)) return 'E-SERVER-003';
  if(/服务器拒绝|数据格式|记录冲突/.test(s)) return 'E-SERVER-005';
  if(/无法连接保存 api|服务器|sqlite|python 服务|api 请求失败|network|fetch|failed to fetch|service unavailable|未保存本次修改/.test(s)) return 'E-SERVER-002';
  if(/愿望|心愿/.test(s)) return 'E-WISH-001';
  if(/兑换|金币不足|已兑完|库存/.test(s)) return 'E-REDEEM-001';
  if(/照片|识别|解析|匹配|拍照|每行/.test(s)) return 'E-IMPORT-001';
  if(/周期|轮次|小组分|个人分|积分|分数|记录|撤回|归零/.test(s)) return 'E-SCORE-001';
  if(/学生|小组|独立小队|分组|组名|参与对象/.test(s)) return 'E-CLASS-001';
  if(/请|先|不能|没有|不足|不能为空|无效|至少|需要|未填写|未选择/.test(s)) return 'E-VALIDATION-001';
  return '';
}
function toast(msg, type, dur){
  const el = document.createElement('div');
  el.className = 'toast ' + (type || '');
  const text = String(msg == null ? '' : msg);
  const code = (type === 'err' || type === 'warn') ? toastErrorCode(text) : '';
  el.textContent = code && !/\[E-[A-Z]+-\d+\]/.test(text) ? '[' + code + '] ' + text : text;
  $('#toastWrap').appendChild(el);
  const hold = Math.max(1200, dur || 2200);
  setTimeout(() => { el.style.opacity = '0'; el.style.transition = 'opacity .3s'; }, hold);
  setTimeout(() => el.remove(), hold + 400);
}
let fResolve = null;
function askConfirm(title, html, okText){
  $('#fTitle').textContent = title;
  $('#fBody').innerHTML = html;
  $('#fYes').textContent = okText || '确定';
  $('#fmask').classList.remove('hidden');
  return new Promise(res => { fResolve = res; });
}
function answerConfirm(v){ $('#fmask').classList.add('hidden'); if(fResolve){ fResolve(v); fResolve = null; } }

/* ═══════════════ 初始化数据（真实花名册：34 人 / 6 组 + 4 独立小队）═══════════════ */
function defaultSettings(){
  return {
    id:'settings', className:'初中班级', termName:'2026 秋季学期',
    cycleWeeks:2, dataState:'real',
    plusReasons:['课堂积极发言','作业优秀','课堂展示','遵守纪律','主动助人','卫生优秀'],
    minusReasons:['上课讲话','作业迟交','课堂走神','扰乱纪律','卫生不合格']
  };
}
function seedFirstRun(){
  let n = 0;
  ROSTER.forEach((row, gi) => {
    const gid = 'G' + (gi + 1);
    data.groups.push({id:gid, name:row.g, type:'team', badge:BADGE_KEYS[gi % BADGE_KEYS.length], createdAt:Date.now(), archived:false});
    row.names.forEach(nm => {
      n += 1;
      data.students.push({sid:'S' + String(n).padStart(2,'0'), name:nm, groupId:gid, createdAt:Date.now()});
    });
  });
  SOLO_NAMES.forEach((nm, si) => {
    n += 1;
    const sid = 'S' + String(n).padStart(2,'0');
    const gid = 'D' + (si + 1);
    data.groups.push({id:gid, name:nm + ' · 独立小队', type:'solo', badge:BADGE_KEYS[(si + 2) % BADGE_KEYS.length], createdAt:Date.now(), archived:false});
    data.students.push({sid, name:nm, groupId:gid, createdAt:Date.now()});
  });
  data.rounds.push({id:'R1', seq:1, name:'第 1 轮 PK', startAt:Date.now(), status:'active', snapshot:null});
  data.meta.push(defaultSettings());
  data.prizes.push(
    {id:uid(), name:'免写一次作业券', cost:5,  honor:0, scope:'one', enabled:true},
    {id:uid(), name:'奖励金币 +3', cost:8,  honor:3, scope:'all', enabled:true},
    {id:uid(), name:'优先挑选座位',   cost:6,  honor:0, scope:'one', enabled:true},
    {id:uid(), name:'奖励金币 +5', cost:12, honor:5, scope:'all', enabled:true},
    {id:uid(), name:'与老师合影留念', cost:10, honor:0, scope:'one', enabled:true},
    {id:uid(), name:'学院小零食一份', cost:7,  honor:0, scope:'one', enabled:true}
  );
  data.shop.push(
    {id:uid(), name:'拼豆材料包', cost:30, stock:-1, img:'', desc:'经典拼豆 DIY 套装', enabled:true},
    {id:uid(), name:'中性笔礼盒', cost:20, stock:-1, img:'', desc:'黑蓝红三色中性笔', enabled:true}
  );
}
async function persistAll(){
  if(!apiReady) throw new Error('SQLite API 尚未连接');
  /* replace 是全量事务：先把已经排队的增量写完，再做快照替换，避免请求乱序 */
  if(pending.size) flush();
  await apiWritePromise;
  await apiJSON('/api/replace', {
    method:'POST',
    body:JSON.stringify({tables:data})
  });
  pending.clear();
  saveError = null;
  setStatus('saved');
}

/* ═══════════════ 通用小工具 ═══════════════ */
const p2 = n => String(n).padStart(2,'0');
const fmtTime = ts => { const d = new Date(ts); return d.getFullYear()+'-'+p2(d.getMonth()+1)+'-'+p2(d.getDate())+' '+p2(d.getHours())+':'+p2(d.getMinutes()); };
const fmtDay  = ts => { const d = new Date(ts); return p2(d.getMonth()+1)+'-'+p2(d.getDate()); };
const groupName = sid => { const s = stud(sid); const g = s && grp(s.groupId); return g ? g.name : '未分组'; };
const typeName = t => t === 'team' ? '多人小组' : '独立小队';
/* 维度显示名：个人分按周期、金币永久、cycle 是历史遗留标签（读数同个人分） */
const dimName = d => d === 'personal' ? '个人分（本轮）' : d === 'honor' ? '金币'
  : d === 'cycle' ? '个人分（旧记录）' : '—';
const dimTag = d => d === 'personal' ? 't-lilac' : d === 'honor' ? 't-gold' : d === 'cycle' ? 't-blue' : 't-lilac';
const TITLES = {overview:'首页概览', quick:'快速加分台', score:'积分操作台', groups:'小组与小队', ranks:'排行榜', shop:'积分商城', games:'游戏中心',
  wheel:'幸运转盘', wishes:'许愿池', archive:'存档与统计', settings:'工作台设置', student:'学生中心'};

function rankRow(no, name, meta, pts, unit, right){
  return '<div class="rank-row">' +
    '<div class="rank-no ' + (no <= 3 ? 'top' + no : '') + '">' + no + '</div>' +
    '<div style="flex:1;min-width:0"><div class="rank-name">' + esc(name) + '</div>' +
    (meta ? '<div class="rank-meta">' + meta + '</div>' : '') + '</div>' +
    (right || ('<div class="rank-pts">' + fmtPts(pts) + '<small>' + (unit || '分') + '</small></div>')) +
  '</div>';
}
function emptyState(title, desc, btn, act){
  return '<div class="empty">' + svg(I.scroll) + '<h4>' + esc(title) + '</h4><p>' + esc(desc) + '</p>' +
    (btn ? '<button class="btn btn-primary" data-act="' + (act || '') + '">' + esc(btn) + '</button>' : '') + '</div>';
}
const statCard = (label, num, sub, icon) =>
  '<div class="stat-card"><div class="label"><span>' + label + '</span><span class="ic">' + svg(icon) + '</span></div>' +
  '<div class="num">' + num + '</div><div class="sub">' + sub + '</div></div>';

/* ═══════════════ ① 首页概览（大卡片布局）═══════════════ */
function renderOverview(){
  const st = settings(), r = activeRound();
  const days = r ? Math.max(0, Math.floor((Date.now() - r.startAt) / 86400000)) : 0;
  const teamTop = rankList('team', r);
  const soloTop = rankList('solo', r);
  const honTop  = honorRank();
  const pendingRedeem = data.redeems.filter(x => x.status === 'pending').length;
  const pendingWish  = data.wishes.filter(x => x.status !== 'done').length;

  const hero = '<div class="hero">' +
    '<div>' +
      '<h1 class="hero-title">' + esc(st.className) + ' · <em>魔法奖励学院</em></h1>' +
      '<p class="hero-sub">' + esc(st.termName) + ' · ' + esc(r ? r.name : '未开启') + ' · 已完成 ' + days + ' 天 · ' +
      data.groups.filter(g => !g.archived && g.type === 'team').length + ' 个多人小组与 ' +
      data.groups.filter(g => !g.archived && g.type === 'solo').length + ' 支独立小队分开排名，公平 PK</p>' +
      '<div style="display:flex;gap:14px;flex-wrap:wrap;margin-top:20px">' +
        '<button class="btn btn-gold btn-lg" data-act="go" data-view="quick">' + svg(I.sparkle) + '快速加分台</button>' +
        '<button class="btn btn-lg" data-act="shotOpen">' + svg(I.camera) + '拍照识别加分</button>' +
        '<button class="btn btn-lg" data-act="importScore">' + svg(I.upload) + '上传表格批量加分</button>' +
      '</div>' +
    '</div>' +
    '<div class="hero-deco">' + svgS(I.owl, 96, 'stroke:#3C3A70;fill:none;stroke-width:1.4;stroke-linecap:round;stroke-linejoin:round;opacity:.9') + '</div>' +
  '</div>';

  const stats = '<div class="grid g4" style="margin-bottom:22px">' +
    statCard('学院人数', data.students.length + '<small style="font-size:16px"> 人</small>', data.groups.filter(g=>g.type==='team').length + ' 个多人小组 · ' + data.groups.filter(g=>g.type==='solo').length + ' 支独立小队', I.users) +
    statCard('本轮 PK 天数', days + '<small style="font-size:16px"> 天</small>', '建议每 ' + st.cycleWeeks + ' 周重置开启新一轮', I.clock) +
    statCard('金币总额', fmtPts(honorRank().reduce((a,b)=>a+b.pts,0)), '永不清零 · 存背包，用于商城兑换', I.coin) +
    statCard('待处理', (pendingRedeem + pendingWish) + '<small style="font-size:16px"> 项</small>', '待发放兑换 ' + pendingRedeem + ' · 待兑现愿望 ' + pendingWish, I.wish) +
  '</div>';

  const card1 = '<div class="big-card">' +
    '<div class="big-head"><div class="crest">' + svg(I.crown) + '</div><div><div class="big-title">本轮小组分榜</div>' +
    '<div class="big-desc">本轮积分，重置即清零</div></div></div>' +
    '<div class="big-body">' +
      (teamTop.length ? teamTop.slice(0,3).map((t,i) => rankRow(i+1, t.name, esc(typeName('team')) + ' · ' + members(t.gid).length + ' 人', t.pts)).join('') : '<p class="muted">还没有小组</p>') +
      (soloTop.length ? '<div style="margin-top:8px;font-size:13.5px;color:var(--muted);font-weight:700">独立小队榜首位</div>' +
        rankRow(1, soloTop[0].name, '独立小队 · 单独排名', soloTop[0].pts) : '') +
    '</div>' +
    '<div class="big-foot"><button class="btn btn-primary" data-act="go" data-view="ranks">查看完整榜单</button></div>' +
    '<div class="spark" style="top:16px;right:18px;transform:rotate(12deg)">' + svgS(I.sparkle, 26, 'stroke:#B08A3C;fill:none;stroke-width:1.6') + '</div></div>';

  const card2 = '<div class="big-card">' +
    '<div class="big-head"><div class="crest crest-gold">' + svg(I.trophy) + '</div><div><div class="big-title">金币榜 · 背包</div>' +
    '<div class="big-desc">金币 · 永不清零，存背包换礼物</div></div></div>' +
    '<div class="big-body">' +
      (honTop.length ? honTop.slice(0,4).map((h,i) => rankRow(i+1, h.s.name, esc(groupName(h.s.sid)), h.pts)).join('') : '<p class="muted">还没有数据</p>') +
    '</div>' +
    '<div class="big-foot"><button class="btn" data-act="go" data-view="ranks" data-tab="honor">查看全部同学</button></div></div>';

  const shopCnt = data.shop.length, redeemCnt = data.redeems.length;
  const card3 = '<div class="big-card">' +
    '<div class="big-head"><div class="crest crest-gold">' + svg(I.gift) + '</div><div><div class="big-title">积分商城</div>' +
    '<div class="big-desc">用金币兑换礼物</div></div></div>' +
    '<div class="big-body"><div class="grid g2" style="gap:14px">' +
      statCard('在售商品', shopCnt + '<small style="font-size:16px"> 件</small>', '可上传商品图片', I.gift) +
      statCard('已兑换', redeemCnt + '<small style="font-size:16px"> 次</small>', pendingRedeem ? pendingRedeem + ' 件待发放' : '兑换记录已留存', I.check) +
    '</div></div>' +
    '<div class="big-foot"><button class="btn btn-primary" data-act="go" data-view="shop">进入商城</button></div></div>';

  const lastDraw = data.draws.slice().sort((a,b) => b.ts - a.ts)[0];
  const card4 = '<div class="big-card">' +
    '<div class="big-head"><div class="crest">' + svg(I.wheel) + '</div><div><div class="big-title">幸运转盘</div>' +
    '<div class="big-desc">消耗本轮个人分，多人小组与独立小队都能抽</div></div></div>' +
    '<div class="big-body">' +
      '<div class="grid g2" style="gap:14px">' +
      statCard('转盘奖项', data.prizes.length + '<small style="font-size:16px"> 项</small>', '可自由新增 / 修改 / 删除', I.star) +
      statCard('抽奖次数', data.draws.length + '<small style="font-size:16px"> 次</small>', lastDraw ? '最近：' + esc(lastDraw.prizeName) : '还没有抽奖记录', I.wheel) +
      '</div>' +
      (teamTop.length ? '<p class="muted" style="margin:14px 0 0">当前积分最高：<b>' + esc(teamTop[0].name) + '</b> ' + fmtPts(teamTop[0].pts) + ' 分</p>' : '') +
    '</div>' +
    '<div class="big-foot"><button class="btn btn-primary" data-act="go" data-view="wheel">去抽奖</button></div></div>';

  const pendingWishCnt = data.wishes.filter(x => x.status !== 'done').length;
  const drawnWishCnt = data.wishes.filter(x => x.drawn && x.status !== 'done').length;
  const poolWishCnt = wishPool().length;
  const lastWish = data.wishes.filter(w => w.drawnAt).sort((a,b) => b.drawnAt - a.drawnAt)[0];
  const card5 = '<div class="big-card">' +
    '<div class="big-head"><div class="crest crest-gold">' + svg(I.wish) + '</div><div><div class="big-title">许愿池</div>' +
    '<div class="big-desc">学生提交愿望，可抽取本轮心愿集中兑现</div></div></div>' +
    '<div class="big-body">' +
      '<div class="grid g2" style="gap:14px">' +
      statCard('待兑现', pendingWishCnt + '<small style="font-size:16px"> 条</small>',
        poolWishCnt ? '可抽取 ' + poolWishCnt + ' 条' : '都抽过了，先兑现或放回', I.wish) +
      statCard('本轮心愿', drawnWishCnt + '<small style="font-size:16px"> 条</small>',
        lastWish ? '最近抽中：' + esc((stud(lastWish.sid) || {}).name || '—') : '还没有抽取记录', I.sparkle) +
      '</div>' +
    '</div>' +
    '<div class="big-foot" style="gap:10px;flex-wrap:wrap">' +
      '<button class="btn btn-gold" data-act="drawWish">' + svg(I.sparkle) + '抽取心愿</button>' +
      '<button class="btn" data-act="go" data-view="wishes">查看愿望池</button></div></div>';

  const recent = allRecords().slice(0,3);
  const card6 = '<div class="big-card">' +
    '<div class="big-head"><div class="crest">' + svg(I.archive) + '</div><div><div class="big-title">历史存档记录</div>' +
    '<div class="big-desc">积分 / 兑换 / 抽奖全部永久留档</div></div></div>' +
    '<div class="big-body">' +
      '<div class="grid g2" style="gap:14px">' +
      statCard('存档条数', allRecords().length + '<small style="font-size:16px"> 条</small>', '不可删除，可筛选与导出', I.archive) +
      statCard('PK 轮次', data.rounds.length + '<small style="font-size:16px"> 轮</small>', '每轮成绩独立存档 · 可删除旧周期', I.refresh) +
      '</div>' +
      (recent.length ? '<div style="margin-top:14px">' + recent.map(rec => '<div class="rank-meta" style="font-size:13.5px">' + fmtTime(rec.ts) + ' · ' + esc(recTitle(rec)) + '</div>').join('') + '</div>' : '') +
    '</div>' +
    '<div class="big-foot"><button class="btn btn-primary" data-act="go" data-view="archive">打开存档与统计</button></div></div>';

  return hero + stats + '<div class="big-grid">' + card1 + card2 + card3 + card4 + card5 + card6 + '</div>';
}

/* ═══════════════ ② 快速加分台（一屏多人 · 点谁给谁加）═══════════════ */
const QK_DIMS = [['personal','个人分（本轮）'],['honor','金币（永久）']];
const QK_SHORT = {personal:'个人分', honor:'金币', cycle:'PK 分'};
const qk = {
  dims:{personal:true, honor:true}, sign:1, amount:2, reason:'',
  multi:false, picked:[], group:'all', kw:'', last:null,
  simple:true, senior:false, fillDim:'personal'
};
const qkSel = () => QK_DIMS.map(d => d[0]).filter(k => qk.dims[k]);
function qkReasonText(){
  const v = (qk.reason || '').trim();
  if(v) return v;
  const st = settings();
  return qk.sign > 0 ? (st.plusReasons[0] || '表现优秀') : (st.minusReasons[0] || '需要改进');
}
/* 极简模式：单一数值录入，不需事由，内部记账也保持干净 */
const qkSimple = () => !qk.senior && !qk.multi && !(qk.reason || '').trim();
/* ── 卡片上「直接填最终分数」：把某个学生的某一套分数直接改成你看到的数字 ── */
const FILL_DIMS = {
  personal: {short:'个人分', get:personalOf, label:'个人分（本轮 · 每周期从零开始）'},
  honor:    {short:'金币',   get:honorOf,    label:'金币（永不清零 · 用于兑换礼物）'}
};
const FILL_ORDER = ['personal','honor'];
/* 「当前设置」摘要：既在极简区显示，也随事由编辑实时刷新 */
function qkSummaryHTML(){
  const dims = qkSel();
  const dimText = dims.length ? dims.map(d => QK_SHORT[d]).join(' + ') : '（还没有选择积分体系）';
  const reason = qkReasonText();
  return '<b>当前设置：</b>' + (qk.sign > 0 ? '加 ' : '减 ') + '<b>' + fmtPts(qk.amount) + ' 分</b> · 记入 <b>' +
    esc(dimText) + '</b>' + ((qk.reason || '').trim() ? ' · 事由 <b>' + esc(reason) + '</b>' : '') +
    '<br><span class="muted">' + (qk.multi
      ? '多选模式：点学生卡片即选中（可跨组多选），底部会出现操作条，一次提交给所有被选中的学生。'
      : '点下面任意学生卡片＝立即按这套设置记分，无需再确认；误点了随时可「撤回」。') + '</span>';
}
function qkList(){
  return qk.group === 'all' ? data.students.slice() : data.students.filter(s => (s.groupId || '') === qk.group);
}
function qcardHTML(s){
  const g = grp(s.groupId);
  const picked = qk.picked.indexOf(s.sid) >= 0;
  const tag = g ? (g.type === 'solo' ? '独立小队 · ' : '') + g.name : '未分组';
  const hasLeft = qk.multi || !!s.avatar;
  const allZero = cycleOfStudent(s.sid) === 0 && honorOf(s.sid) === 0 && personalOf(s.sid) === 0;
  const fd = FILL_DIMS[qk.fillDim] || FILL_DIMS.personal;
  const fillNow = fd.get(s.sid);
  return '<div class="qcard' + (qk.multi ? ' multi' : '') + (picked ? ' picked' : '') + (hasLeft ? ' has-left' : '') +
      '" data-act="qhit" data-sid="' + s.sid + '" data-name="' + esc(s.name) + '" data-grp="' + esc(g ? g.name : '') + '">' +
    (qk.multi
      ? '<div class="qpick' + (picked ? ' on' : '') + '">' + (picked ? svg(I.check) : '') + '</div>'
      : (s.avatar ? '<img class="qav" src="' + s.avatar + '" alt="">' : '')) +
    '<div class="qname">' + esc(s.name) + '</div>' +
    '<div class="qgrp">' + esc(tag) + '</div>' +
    '<div class="qpts">' +
      '<div class="qp p"><div class="k">个人分</div><div class="v">' + fmtPts(personalOf(s.sid)) + '</div></div>' +
      '<div class="qp h"><div class="k">金币</div><div class="v">' + fmtPts(honorOf(s.sid)) + '</div></div>' +
    '</div>' +
    (qk.multi ? '' :
      /* ── 直接填最终分数（不需要算加减，填完回车即生效）── */
      '<div class="qfill" title="直接填这个学生最后的分数，填完按回车或点✓即可">' +
        '<span class="qf-hint">填分</span>' +
        '<span class="qf-dim" data-act="qfilldim">' + fd.short + '</span>' +
        '<input class="qf-in" type="number" step="0.1" data-qfill="' + s.sid + '" value="' + fmtPts(fillNow) +
          '" title="直接填最终分数，例如 14.5" placeholder="' + fmtPts(fillNow) + '">' +
        '<button class="qf-ok" data-act="qfillgo" data-sid="' + s.sid + '" title="把分数改成框里的数字">' +
          svg(I.check) + '改</button>' +
      '</div>') +
    (qk.multi ? '' :
      '<div class="qcard-tools">' +
        '<button class="qtool" data-act="setScore" data-sid="' + s.sid + '" title="精确设定三个分数">' + svg(I.edit) + '</button>' +
        '<button class="qtool danger' + (allZero ? ' disabled' : '') + '" data-act="zeroStu" data-sid="' + s.sid +
          '" title="' + (allZero ? '分数已经是 0' : '把该生分数清零') + '">' + svg(I.eraser) + '</button>' +
        '<button class="qtool" data-act="openScore" data-tt="student" data-tid="' + s.sid +
          '" data-sign="1" title="完整加减分面板">' + svg(I.plus) + '</button>' +
      '</div>') +
    '</div>';
}
function undoBarHTML(){
  if(!qk.last) return '';
  const dl = qk.last.delta == null ? '' : ' · ' + (qk.last.delta > 0 ? '+' : '') + fmtPts(qk.last.delta) + ' 分';
  return svg(I.clock) + '<span>刚刚：<b>' + esc(qk.last.label) + '</b>' + dl +
    ' · ' + qk.last.dims.map(d => QK_SHORT[d]).join('、') + ' · 事由 ' + esc(qk.last.reason) +
    ' · ' + fmtTime(qk.last.ts) + '（共 ' + qk.last.n + ' 条记录）</span>' +
    '<button class="btn btn-sm" data-act="qundo">' + svg(I.refresh) + '撤回这一次</button>';
}
function refreshQUndo(){ const b = document.getElementById('qUndoBox'); if(b) b.innerHTML = undoBarHTML(); }
function dockHTML(){
  const n = qk.picked.length;
  const dt = qkSel().length ? qkSel().map(d => QK_SHORT[d]).join(' + ') : '未选择体系';
  return '<span>' + svg(I.check) + ' 已选 ' + n + ' 人 · ' + (qk.sign > 0 ? '加 ' : '减 ') + fmtPts(qk.amount) + ' 分 · ' +
    esc(dt) + ' · ' + esc(qkReasonText()) + '</span>' +
    '<button class="dbtn" data-act="qcommit"' + (qkSel().length ? '' : ' disabled') + '>' +
      (qk.sign > 0 ? '给这 ' + n + ' 人加分' : '给这 ' + n + ' 人减分') + '</button>' +
    '<button class="dbtn ghost" data-act="qclear">清空选择</button>' +
    '<button class="dbtn ghost" data-act="qmode" data-v="0">退出多选</button>';
}
function syncQDock(){
  let d = document.getElementById('qDock');
  const show = currentView === 'quick' && mode === 'teacher' && qk.multi && qk.picked.length > 0;
  if(!show){ if(d) d.remove(); document.body.classList.remove('qdock-on'); return; }
  if(!d){ d = document.createElement('div'); d.className = 'qdock'; d.id = 'qDock'; document.body.appendChild(d); }
  d.innerHTML = dockHTML();
  document.body.classList.add('qdock-on');
}
function renderQuick(){
  const st = settings();
  const dims = qkSel(), amount = r1(qk.amount || 0), sign = qk.sign, reason = qkReasonText();
  const list = qkList(), groups = data.groups.filter(g => !g.archived);

  const dimBtns = QK_DIMS.map(d =>
    '<button class="qbtn sm' + (qk.dims[d[0]] ? ' on dim-' + d[0] : '') + '" data-act="qdim" data-k="' + d[0] + '">' +
    (qk.dims[d[0]] ? svg(I.check) : '') + d[1] + '</button>').join('');
  const reasonBtns = (sign > 0 ? st.plusReasons : st.minusReasons).map(r =>
    '<button class="qbtn sm reason' + (qk.reason === r ? ' on' : '') + '" data-act="qreason" data-v="' + esc(r) + '">' +
    esc(r) + '</button>').join('');
  const grpBtns = groups.map(g =>
    '<button class="qbtn" data-act="qgroup" data-gid="' + g.id + '">' +
    esc(g.name.replace(' · 独立小队','')) + '<em>' + members(g.id).length + '人</em></button>').join('');
  const chips = '<button class="qfchip' + (qk.group === 'all' ? ' on' : '') + '" data-act="qfilter" data-g="all">全部 <small>' +
      data.students.length + '</small></button>' +
    groups.map(g => '<button class="qfchip' + (qk.group === g.id ? ' on' : '') + '" data-act="qfilter" data-g="' + g.id + '">' +
      esc(g.name.replace(' · 独立小队','')) + ' <small>' + members(g.id).length + '</small></button>').join('');
  const dimText = dims.length ? dims.map(d => QK_SHORT[d]).join(' + ') : '（还没有选择积分体系）';

  /* 体系按钮：极简模式下摆在常显位置，改起来不用展开 */
  const dimLite = '<div class="qdims-lite">' + dimBtns + '</div>';

  /* ── 极简模式：只填一个数字 ── */
  const simpleBar = '<div class="qsimple">' +
      '<span class="qlabel">分值</span>' +
      '<div class="qmode"><button class="' + (sign > 0 ? 'on' : '') + '" data-act="qsign" data-v="1" title="点学生时给他加分">加分</button>' +
      '<button class="' + (sign < 0 ? 'on' : '') + '" data-act="qsign" data-v="-1" title="点学生时给他减分">减分</button></div>' +
      '<input class="qs-big" id="qAmt" type="number" min="0.1" step="0.1" max="999" value="' + fmtPts(amount) + '" title="填数字即可，支持 1 位小数">' +
      '<button class="qbtn sm" data-act="qamtstep" data-v="-1" title="分值减 1">−1</button>' +
      '<button class="qbtn sm" data-act="qamtstep" data-v="1" title="分值加 1">+1</button>' +
      '<span class="muted" style="font-size:14px">常用：</span>' +
      [1,2,3,5].map(a => '<button class="qbtn sm' + (amount === a ? ' on' + (sign < 0 ? ' minus' : '') : '') +
        '" data-act="qamt" data-v="' + a + '">' + a + '</button>').join('') +
      '<button class="qbtn sm' + ((qk.senior || qk.multi || dims.length !== 2 || qk.reason) ? ' on' : '') +
        '" data-act="qsenior">⚙ 更多设置</button>' +
    '</div>' +
    '<div class="qsimple" style="padding-top:2px">' +
      '<span class="qlabel">记到</span>' + dimLite +
      '<span class="muted" style="font-size:13.5px">默认同时记「个人分 + 金币」；只想记一个就点掉另一个</span>' +
      (qk.multi
        ? '<button class="qbtn sm on" data-act="qmode" data-v="0" title="退出多选，回到「点谁给谁记分」">' + svg(I.refresh) + '退出多选</button>'
        : '<button class="qbtn sm" data-act="qmode" data-v="1" title="勾选多名学生，一次提交">多选批量</button>') +
      '<button class="qbtn sm" data-act="importScore">' + svg(I.upload) + '粘贴一整批</button>' +
      '<button class="qbtn sm" data-act="shotOpen">' + svg(I.camera) + '拍照识别</button>' +
    '</div>' +
    '<div class="qsimple" style="padding-top:2px">' +
      '<span class="muted" style="font-size:13.5px"><b>最推荐 · 直接填分：</b>每张学生卡片下都有一个「填分」框，' +
      '把计分表上那个学生的分数<b>原样敲进去</b>（比如钟佳雯 14.5 分就填 <b>14.5</b>），按 <b>回车</b> 或点「改」即可，' +
      '不用自己算加减。框左边的小标签点一下可切换这条分记到 <b>个人分／金币</b>哪一套。</span>' +
      '<button class="qbtn sm" data-act="qfillzero">' + svg(I.eraser) + '把这一套分全班归零</button>' +
    '</div>' +
    '<div class="qsimple" style="padding-top:2px">' +
      '<span class="muted" style="font-size:13.5px">另外三种录法：① 上方填数字后点学生名字 <b>单点即记</b>（适合整排加分）；' +
      '② 点卡片右上角 <b>✎</b> 一次设定三个分数；③ 从班级电脑计分表 <b>Ctrl+C → Ctrl+V 粘贴一整批</b>。' +
      '要清零点卡片右上角的橡皮擦。</span>' +
    '</div>';

  /* ── 更多设置（默认折叠）── */
  const seniorBar = '<div class="qsimple" style="display:none"></div>';
  const senior = '<details class="qsenior"' + (qk.senior || qk.multi ? ' open' : '') + '>' +
    '<summary>更多设置（事由、整组一键、上传表格、点名方式、学生头像）</summary>' +
    '<div class="qrow"><span class="qlabel">事由</span><div style="display:flex;gap:10px;flex-wrap:wrap">' + reasonBtns + '</div>' +
      '<input id="qReasonC" placeholder="选填，留空用「' + esc(qk.sign > 0 ? (st.plusReasons[0] || '表现优秀') : (st.minusReasons[0] || '需要改进')) + '」" value="' + esc(qk.reason) + '" style="flex:1;min-width:210px;height:46px;' +
      'border:1px solid var(--line);border-radius:15px;padding:0 16px;font-size:15.5px;font-family:inherit"></div>' +
    '<div class="qrow"><span class="qlabel">点名</span>' +
      '<div class="qmode"><button class="' + (!qk.multi ? 'on' : '') + '" data-act="qmode" data-v="0" title="点学生卡片立即按上方设置记分">单点即加</button>' +
      '<button class="' + (qk.multi ? 'on' : '') + '" data-act="qmode" data-v="1" title="勾选多名学生，一次提交">多选批量</button></div>' +
      '<input id="qSearch" placeholder="搜索姓名或小组" value="' + esc(qk.kw) + '" style="width:190px;height:50px;' +
      'border:1px solid var(--line);border-radius:15px;padding:0 16px;font-size:15.5px;font-family:inherit">' +
      '<button class="qbtn sm" data-act="importScore">' + svg(I.upload) + '上传表格批量加分</button>' +
      '<button class="qbtn sm" data-act="shotOpen">' + svg(I.camera) + '拍照识别加分</button>' +
      '<button class="qbtn sm" data-act="avatar">' + svg(I.camera) + '学生头像</button>' +
      '<button class="qbtn sm" data-act="qreset">' + svg(I.refresh) + '恢复默认</button></div>' +
    '<div class="q-summary">' + qkSummaryHTML() + '</div></details>';

  const bar = '<div class="quick-bar">' + simpleBar + senior +
    '<div id="qUndoBox">' + undoBarHTML() + '</div></div>';

  return '<div class="notice">' + svg(I.sparkle) + '<div><b>快速加分台：一屏看到全班，点谁就给谁记分。</b>' +
    '<b>想直接记最终分数</b>：用每张卡片下面的「填分」框敲一个数字、回车即生效（最适合每周把计分表汇总进来）。' +
    '平时零碎加分：先在上方填一个<b>数字</b>（默认同时记个人分和金币），再点学生卡片即可，无需再确认。' +
    '需要改事由、整组一键等，展开下方「更多设置」。' +
    '每一次写入都会即时存档；撤回采用「补写一条反向记录」的方式，原记录仍然保留，符合只增不删的存档原则。</div></div>' +
    bar +
    (list.length
      ? '<div class="qfilter">' + chips + '</div><div class="qgrid" id="qGrid">' + list.map(qcardHTML).join('') + '</div>' +
        '<div class="empty hidden" id="qNone">' + svg(I.search) + '<h4>没有匹配的学生</h4><p>换个关键词，或点上方的「全部」</p></div>'
      : (qk.group !== 'all'
          ? '<div class="qfilter">' + chips + '</div>' + emptyState('这个小组里还没有学生', '可以点上面的「全部」看全班，或到「小组与小队」给这个组添加成员', '查看全班学生', 'qall')
          : emptyState('这里还没有学生', '请到「工作台设置」里粘贴或上传花名册', '', ''))) +
    '<details class="qsenior" style="margin-top:24px"><summary>整组一键（按上方设置一次给整组记分）</summary>' +
      '<p class="muted" style="font-size:14.5px;margin:10px 0 0">给小组记分＝给组内每人各记一份个人分，小组分自动加总。</p>' +
      '<div class="qgrpbar">' + grpBtns + '</div></details>';
}
function applyQFilter(){
  const kw = (qk.kw || '').trim().toLowerCase();
  let shown = 0;
  $$('#qGrid .qcard').forEach(c => {
    const hit = !kw || (c.dataset.name || '').toLowerCase().indexOf(kw) >= 0 ||
      (c.dataset.grp || '').toLowerCase().indexOf(kw) >= 0;
    c.classList.toggle('hidden', !hit);
    if(hit) shown += 1;
  });
  const em = document.getElementById('qNone');
  if(em) em.classList.toggle('hidden', shown > 0 || !kw);
}
function refreshQCard(sid){
  const el = document.querySelector('.qcard[data-sid="' + sid + '"]');
  if(!el) return;
  const vs = el.querySelectorAll('.qp .v');
  if(vs.length === 2){
    vs[0].textContent = fmtPts(personalOf(sid));
    vs[1].textContent = fmtPts(honorOf(sid));
  }
}
function qFly(sid, delta){
  const el = document.querySelector('.qcard[data-sid="' + sid + '"]');
  if(!el) return;
  const f = document.createElement('div');
  f.className = 'qfly' + (delta < 0 ? ' neg' : '');
  f.textContent = (delta > 0 ? '+' : '') + fmtPts(delta);
  el.appendChild(f);
  el.classList.add('cycle-hit');
  requestAnimationFrame(() => f.classList.add('hit'));
  setTimeout(() => { f.remove(); el.classList.remove('cycle-hit'); }, 980);
}
/* 一次写入一批记录：sids 为学生，gids 为小组 / 独立小队。
   新模型下所有分数一律记在个人名义下；给小组记分＝给组内每人各记一份，
   小组总分由 cyclePts 自动加总得出，因此这里不再产生 sid:null 的小组记录。 */
function quickAdd(sids, gids){
  if(READONLY){ toast('这是一份只读离线副本，不能修改数据', 'warn'); return null; }
  const dims = qkSel();
  if(!dims.length){ toast('请先选择至少一套积分体系', 'warn'); return null; }
  if(!(qk.amount > 0)){ toast('分值需要大于 0', 'warn'); return null; }
  const reason = qkReasonText();
  const delta = r1(qk.sign * qk.amount);
  const rid = activeRound() ? activeRound().id : '';
  const ts = Date.now(), batch = uid();
  const made = [];
  /* 只有「本轮个人分 / 历史 cycle 分」挂轮次；金币永不带轮次（换周期不清零） */
  const push = o => { const r = Object.assign({id:uid(), ts:ts, kind:'score', delta:delta, reason:reason,
    roundId:(o.dim === 'personal' || o.dim === 'cycle') ? rid : '', batch:batch, operator:'teacher', src:'quick'}, o);
    r.roundId = (r.dim === 'personal' || r.dim === 'cycle') ? rid : '';
    data.records.push(r); queuePut('records', r); made.push(r); };
  const targets = [];
  (sids || []).forEach(sid => { const s = stud(sid); if(s) targets.push(s); });
  (gids || []).forEach(gid => { if(grp(gid)) members(gid).forEach(m => targets.push(m)); });
  dims.forEach(dim => {
    targets.forEach(s => push({dim:dim, sid:s.sid, gid:s.groupId || null}));
  });
  if(!made.length) return null;
  return {batch:batch, ts:ts, delta:delta, dims:dims, reason:reason, n:made.length,
    sids:made.filter(r => r.sid).map(r => r.sid)};
}
function markQkLast(r, label){
  qk.last = {batch:r.batch, ts:r.ts, delta:r.delta, dims:r.dims, reason:r.reason, label:label, n:r.n};
}
function undoBatch(batch){
  const rs = data.records.filter(r => r.batch === batch && r.kind === 'score' && !r.reversed);
  if(!rs.length){ toast('这一批已经没有可撤回的记录', 'warn'); return 0; }
  const ts = Date.now(), nb = uid();
  rs.forEach(r => {
    const n = {id:uid(), ts:ts, kind:'score', dim:r.dim, delta:r1(-r.delta), reason:'冲正：' + r.reason,
      sid:r.sid, gid:r.gid, roundId:r.roundId, batch:nb, operator:'teacher'};
    data.records.push(n); queuePut('records', n);
    r.reversed = true; upsert('records', r);
  });
  return rs.length;
}
function qHit(sid){
  const s = stud(sid); if(!s) return;
  if(qk.multi){
    const i = qk.picked.indexOf(sid);
    if(i >= 0) qk.picked.splice(i, 1); else qk.picked.push(sid);
    const on = qk.picked.indexOf(sid) >= 0;
    const el = document.querySelector('.qcard[data-sid="' + sid + '"]');
    if(el){
      el.classList.toggle('picked', on);
      const pk = el.querySelector('.qpick');
      if(pk){ pk.classList.toggle('on', on); pk.innerHTML = on ? svg(I.check) : ''; }
    }
    syncQDock();
    return;
  }
  const r = quickAdd([sid], []);
  if(!r) return;
  qFly(sid, r.delta);
  refreshQCard(sid);
  markQkLast(r, s.name);
  refreshQUndo();
  toast((r.delta > 0 ? '已给 ' : '已给 ') + s.name + (r.delta > 0 ? ' 加 ' : ' 减 ') + fmtPts(Math.abs(r.delta)) + ' 分（' +
    r.dims.map(d => QK_SHORT[d]).join('、') + '）', r.delta > 0 ? 'gold' : '');
}
function qGroup(gid){
  const g = grp(gid); if(!g) return;
  const r = quickAdd([], [gid]);
  if(!r) return;
  const ms = members(gid);
  ms.forEach((m, i) => setTimeout(() => { qFly(m.sid, r.delta); refreshQCard(m.sid); }, i * 55));
  markQkLast(r, g.name + ' 全组 ' + ms.length + ' 人');
  refreshQUndo();
  toast('已给 ' + g.name + ' 全组 ' + ms.length + ' 人各' + (r.delta > 0 ? '加 ' : '减 ') + fmtPts(Math.abs(r.delta)) + ' 分',
    r.delta > 0 ? 'gold' : '');
}

/* ═══════════════ ③ 积分操作台 ═══════════════ */
function stuCardHTML(s){
  const g = grp(s.groupId);
  const gLabel = g ? (g.type === 'solo' ? '独立小队 · ' : '') + g.name : '未分组';
  return '<div class="stu-card" data-name="' + esc(s.name) + '" data-grp="' + esc(g ? g.name : '') + '">' +
    '<div class="stu-top"><div><div class="stu-name">' + esc(s.name) + '</div><div class="stu-meta">' + esc(gLabel) + '</div></div>' +
    '<span class="tag t-gray">' + s.sid + '</span></div>' +
    '<div class="stu-scores">' +
      '<div class="sc personal"><div class="k">个人分（本轮）</div><div class="v">' + fmtPts(personalOf(s.sid)) + '</div></div>' +
      '<div class="sc honor"><div class="k">金币</div><div class="v">' + fmtPts(honorOf(s.sid)) + '</div></div>' +
      '<div class="sc personal"><div class="k">个人分(本轮)</div><div class="v">' + fmtPts(personalOf(s.sid)) + '</div></div>' +
    '</div>' +
    '<div class="stu-actions">' +
      '<button class="btn btn-primary" data-act="openScore" data-tt="student" data-tid="' + s.sid + '" data-sign="1">' + svg(I.plus) + '加分</button>' +
      '<button class="btn btn-danger" data-act="openScore" data-tt="student" data-tid="' + s.sid + '" data-sign="-1">' + svg(I.minus) + '减分</button>' +
      '<button class="btn btn-sm" data-act="setScore" data-sid="' + s.sid + '">' + svg(I.keypad) + '手输</button>' +
      '<button class="btn btn-sm" data-act="stuDetail" data-sid="' + s.sid + '">明细</button>' +
    '</div></div>';
}
function renderScore(){
  const grpRows = data.groups.filter(g => !g.archived).map(g =>
    '<div class="rank-row">' +
      '<div class="crest" style="width:44px;height:44px;border-radius:13px">' + badgeSVG(g.badge) + '</div>' +
      '<div style="flex:1;min-width:0"><div class="rank-name">' + esc(g.name) + '</div>' +
      '<div class="rank-meta">' + typeName(g.type) + ' · ' + members(g.id).length + ' 人 · 金币合计 ' +
        fmtPts(sum(members(g.id), m => honorOf(m.sid))) + ' 分</div></div>' +
      '<div class="rank-pts">' + fmtPts(cyclePts(g.id)) + '<small>分</small></div>' +
      '<button class="btn btn-primary btn-sm" data-act="openScore" data-tt="group" data-tid="' + g.id + '" data-sign="1">' + svg(I.plus) + '组加分</button>' +
      '<button class="btn btn-danger btn-sm" data-act="openScore" data-tt="group" data-tid="' + g.id + '" data-sign="-1">' + svg(I.minus) + '组减分</button>' +
    '</div>').join('');

  return '<div class="notice">' + svg(I.star) + '<div><b>三套积分互相独立，互不干扰：</b>' +
    '① <b>个人分</b>——记在<b>个人名义</b>下，每个周期从零开始；<b>小组分＝组内每个人个人分的总和</b>，所以给个人加分小组分会自动跟着涨。' +
    '② <b>金币</b>——永不清零，存在每个学生的背包里，用来兑换礼物。一次加减分可自由勾选写入哪几套。</div></div>' +
  '<div class="card card--scroll"><div class="card-head">' +
    '<div><h3 class="card-title">' + svg(I.users) + '按学生加减分</h3>' +
    '<p class="card-sub">共 ' + data.students.length + ' 名学生 · 点击加分 / 减分选择理由</p></div>' +
    '<div class="field" style="min-width:260px"><input id="stuSearch" placeholder="搜索姓名或小组…" data-act="search"></div>' +
  '</div>' +
  '<div class="stu-grid" id="stuGrid">' + data.students.map(stuCardHTML).join('') + '</div>' +
  '<div class="empty hidden" id="searchEmpty">' + svg(I.search) + '<h4>没有匹配的学生</h4><p>换个关键词试试</p></div>' +
  '</div>' +
  '<div class="card card--scroll"><div class="card-head"><div>' +
    '<h3 class="card-title">' + svg(I.trophy) + '按小组加减分</h3>' +
    '<p class="card-sub">学校 / 班级层面的集体表现，建议直接给小组计分</p></div></div>' + grpRows + '</div>';
}

/* ═══════════════ ③ 小组与小队管理 ═══════════════ */
function grpCardHTML(g){
  const ms = members(g.id);
  const isSolo = g.type === 'solo';
  const others = data.students.filter(s => s.groupId !== g.id)
    .map(s => '<option value="' + s.sid + '">' + esc(s.name) + '（' + esc(groupName(s.sid)) + '）</option>').join('');
  return '<div class="grp-card">' +
    '<div class="grp-head">' +
      '<div class="crest" data-act="pickBadge" data-gid="' + g.id + '" title="点击更换徽章">' + badgeSVG(g.badge) + '</div>' +
      '<div style="flex:1;min-width:0">' +
        '<input class="grp-name-input" value="' + esc(g.name) + '" data-act="renameGroup" data-gid="' + g.id + '" title="点这里可直接改组名">' +
        '<div class="stu-meta">' + typeName(g.type) + ' · ' + ms.length + ' 人 · 本轮小组分 <b>' + fmtPts(cyclePts(g.id)) + '</b> 分</div>' +
      '</div>' +
    '</div>' +
    '<div class="mem-wrap">' + (ms.length ? ms.map(m =>
      '<span class="mem-chip">' + esc(m.name) + '<span class="mv" data-act="moveMember" data-sid="' + m.sid + '">调组</span></span>').join('')
      : '<span class="muted">暂无成员，从下方下拉框添加</span>') + '</div>' +
    '<div class="grp-foot">' +
      '<select style="flex:1;min-width:180px;height:38px;border:1px solid var(--line);border-radius:10px;padding:0 10px;font-size:14px;font-family:inherit;background:#fff" data-act="addMember" data-gid="' + g.id + '">' +
        '<option value="">＋ 添加 / 调入成员…</option>' + others + '</select>' +
      (isSolo ? '<button class="btn btn-sm" data-act="toTeam" data-gid="' + g.id + '">转回多人小组</button>'
              : '<button class="btn btn-sm btn-danger" data-act="dissolve" data-gid="' + g.id + '">解散小组</button>') +
    '</div></div>';
}
function renderGroups(){
  const teamRank = rankList('team'), soloRank = rankList('solo');
  const rankBlock = (list, type) => list.length ? list.map((t,i) =>
      rankRow(i+1, t.name, typeName(type) + ' · ' + members(t.gid).map(m => m.name).join('、'), t.pts)).join('')
    : '<p class="muted">暂无' + typeName(type) + '</p>';
  return '<div class="notice">' + svg(I.scale) + '<div>调组、解散、改名后，<b>学生的个人分与金币自动跟随学生本人迁移</b>；' +
    '个人分与金币都随学生本人一起转到新小组（记录本身永久留档，不会丢失）。独立小队单独排名，同样可以参加转盘抽奖。</div></div>' +
  '<div class="card card--scroll"><div class="card-head"><div>' +
    '<h3 class="card-title">' + svg(I.users) + '小组管理</h3>' +
    '<p class="card-sub">改组名直接点名字修改 · 点徽章换图案 · 下拉框添加或调入成员</p></div>' +
    '<div style="display:flex;gap:10px;flex-wrap:wrap">' +
      '<button class="btn btn-primary" data-act="newGroup">' + svg(I.plus) + '新增小组</button>' +
      '<button class="btn" data-act="autoGroup">' + svg(I.refresh) + '自动分组</button>' +
    '</div></div>' +
    '<div class="grp-grid">' + data.groups.filter(g => !g.archived).map(grpCardHTML).join('') + '</div>' +
    (ungrouped().length ? '<div style="margin-top:18px"><b>未分组学生：</b>' +
      ungrouped().map(s => '<span class="mem-chip" style="margin:4px 6px 0 0">' + esc(s.name) + '</span>').join('') + '</div>' : '') +
  '</div>' +
  '<div class="grid g2">' +
    '<div class="card"><div class="card-head"><h3 class="card-title">' + svg(I.trophy) + '多人小组榜（本轮小组分）</h3></div>' + rankBlock(teamRank,'team') + '</div>' +
    '<div class="card"><div class="card-head"><h3 class="card-title">' + svg(I.shield) + '独立小队榜（本轮小组分）</h3></div>' + rankBlock(soloRank,'solo') + '</div>' +
  '</div>';
}

/* ═══════════════ ④ 排行榜 ═══════════════ */
let rankTab = 'team';
function renderRanks(){
  const r = (rankRoundId && data.rounds.find(x => x.id === rankRoundId)) || activeRound();
  const tabs = [['team','多人小组榜'],['solo','独立小队榜'],['personal','个人分榜（本轮）'],['honor','金币榜']];
  let body = '';
  if(rankTab === 'team' || rankTab === 'solo'){
    const list = rankList(rankTab, r);
    body = list.length ? list.map((t,i) => rankRow(i+1, t.name,
      typeName(t.type) + ' · ' + members(t.gid).length + ' 人 · ' + members(t.gid).map(m => m.name).join('、'), t.pts)).join('')
      : emptyState('还没有小组成绩','去「小组与小队」添加小组，然后开始加减分吧','去小组管理','go-groups');
  } else if(rankTab === 'personal'){
    const list = personalRank();
    body = list.length ? list.map((h,i) => rankRow(i+1, h.s.name, esc(groupName(h.s.sid)) + ' · 个人分 ' + fmtPts(personalOf(h.s.sid)) + ' · 金币 ' + fmtPts(honorOf(h.s.sid)), h.pts)).join('')
      : '<p class="muted">暂无数据</p>';
  } else {
    const list = honorRank();
    body = list.length ? list.map((h,i) => rankRow(i+1, h.s.name, esc(groupName(h.s.sid)) + ' · 可兑换余额 ' + fmtPts(h.pts) + ' 分', h.pts)).join('')
      : '<p class="muted">暂无数据</p>';
  }
  const roundSel = '<select style="height:46px;border:1px solid var(--line);border-radius:12px;padding:0 14px;font-size:15px;font-family:inherit;background:#fff" data-act="pickRound" id="rankRound">' +
    data.rounds.slice().sort((a,b) => b.seq - a.seq).map(x => '<option value="' + x.id + '"' + (x.id === rankRoundId ? ' selected' : '') + '>' + esc(x.name) + (x.status === 'active' ? '（进行中）' : '（已存档）') + '</option>').join('') + '</select>';
  return '<div class="card card--scroll"><div class="card-head">' +
    '<div><h3 class="card-title">' + svg(I.trophy) + '学院排行榜</h3>' +
    '<p class="card-sub">多人小组与独立小队分开排名，保证公平；切换轮次可回看历史成绩</p></div>' +
    '<div style="display:flex;gap:12px;align-items:center;flex-wrap:wrap">' + roundSel +
    '<button class="btn btn-primary" data-act="resetRound">' + svg(I.refresh) + '重置并开启新一轮</button></div></div>' +
    '<div class="seg" style="margin-bottom:20px">' + tabs.map(t =>
      '<button class="opt ' + (rankTab === t[0] ? 'active' : '') + '" data-act="rankTab" data-tab="' + t[0] + '">' + t[1] + '</button>').join('') + '</div>' +
    body + '</div>';
}
let rankRoundId = '';

/* ═══════════════ ⑤ 积分商城 ═══════════════ */
function shopCardHTML(it, studentMode){
  const soldOut = it.stock === 0;
  const img = it.img ? '<img src="' + it.img + '" alt="' + esc(it.name) + '">' : svg(I.gift);
  const acts = studentMode
    ? '<button class="btn btn-block" disabled>' + svg(I.lock) + (soldOut ? '已兑完' : '请班主任兑换') + '</button>'
    : '<button class="btn btn-primary btn-sm" data-act="redeem" data-id="' + it.id + '"' + (soldOut ? ' disabled' : '') + '>兑换</button>' +
      '<button class="btn btn-sm" data-act="editItem" data-id="' + it.id + '">编辑</button>' +
      '<button class="btn btn-sm btn-danger" data-act="delItem" data-id="' + it.id + '">删除</button>';
  return '<div class="shop-card"><div class="shop-img">' + img + '</div>' +
    '<div class="shop-body"><div class="shop-name">' + esc(it.name) + '</div>' +
    (it.desc ? '<div class="stu-meta">' + esc(it.desc) + '</div>' : '') +
    '<div class="shop-cost">' + fmtPts(it.cost) + ' 金币</div>' +
    '<div class="stu-meta">' + (it.stock < 0 || it.stock == null ? '不限量' : (soldOut ? '<span class="tag t-red">已兑完</span>' : '剩余 ' + it.stock + ' 件')) + '</div></div>' +
    '<div class="shop-acts">' + acts + '</div></div>';
}
function renderShop(){
  const recs = data.redeems.slice().sort((a,b) => b.ts - a.ts);
  const ts = settings();
  const table = recs.length ? '<div class="table-wrap"><table class="table"><thead><tr>' +
      '<th>时间</th><th>学生</th><th>商品</th><th class="num">消耗金币</th><th>状态</th><th>操作</th></tr></thead><tbody>' +
      recs.map(x => '<tr><td>' + fmtTime(x.ts) + '</td><td class="name">' + esc((stud(x.sid)||{}).name || '—') + '</td>' +
        '<td>' + esc(x.name) + '</td><td class="num">' + fmtPts(x.cost) + '</td>' +
        '<td>' + (x.status === 'pending' ? '<span class="tag t-amber">待发放</span>' : '<span class="tag t-green">已发放</span>') + '</td>' +
        '<td>' + (x.status === 'pending' ? '<button class="btn btn-sm" data-act="given" data-id="' + x.id + '">标记已发放</button>' : '<span class="muted">已留存</span>') + '</td></tr>').join('') +
      '</tbody></table></div>' : emptyState('还没有兑换记录','学生用金币兑换后，这里会自动留存每一次记录','','');
  return '<div class="notice">' + svg(I.gift) + '<div>商品用于消耗<b>金币</b>（存背包里、永不清零的那一套）。兑换后系统自动扣减金币并留存记录，' +
    '发放礼物后点「标记已发放」即可。金币靠日常表现持续累积，本轮个人分不理想的同学同样可以攒金币换礼物。</div></div>' +
  '<div class="card card--scroll"><div class="card-head"><div>' +
    '<h3 class="card-title">' + svg(I.gift) + '在售商品</h3>' +
    '<p class="card-sub">共 ' + data.shop.length + ' 件 · ' + esc(ts.termName) + '</p></div>' +
    '<button class="btn btn-primary" data-act="newItem">' + svg(I.plus) + '新增商品</button></div>' +
    (data.shop.length ? '<div class="shop-grid">' + data.shop.map(it => shopCardHTML(it, mode === 'student')).join('') + '</div>'
      : emptyState('还没有商品','点右上角「新增商品」，填写名称与所需金币，可上传商品图片','','')) +
  '</div>' +
  '<div class="card card--scroll"><div class="card-head"><h3 class="card-title">' + svg(I.archive) + '兑换记录（永久留存）</h3></div>' + table + '</div>';
}

/* ═══════════════ 游戏中心 ═══════════════ */
function renderGames(){
  const games = [
    {name:'英语训练营',desc:'英语词汇与知识闯关练习',detail:'在互动题目中练习英语，挑战自己的知识掌握程度。',href:'games/english/english.html',icon:'📚',theme:'english'},
    {name:'中国省份拼图',desc:'中国 34 个省级行政区地图拼图',detail:'把省份碎片拖回正确位置，完成中国地图。',href:'games/china-province-puzzle/index.html',icon:'🗺️',theme:'china'}
  ];
  return '<div class="card card--scroll"><div class="card-head"><div><h3 class="card-title">' + svg(I.sparkle) + '游戏中心</h3>' +
    '<p class="card-sub">选择一款游戏，在新标签页中打开</p></div><span class="tag t-blue">2 款游戏</span></div>' +
    '<div class="shop-grid game-grid">' + games.map(function(g){
      return '<a class="shop-card game-card" href="' + g.href + '" target="_blank" rel="noopener noreferrer">' +
        '<div class="shop-img game-cover ' + g.theme + '"><span aria-hidden="true">' + g.icon + '</span></div>' +
        '<div class="shop-body"><div class="shop-name">' + g.name + '</div><div class="stu-meta">' + g.desc + '</div>' +
        '<div class="game-description">' + g.detail + '</div></div>' +
        '<div class="game-card-foot"><span>打开游戏</span><span aria-hidden="true">↗</span></div></a>';
    }).join('') + '</div></div>';
}

/* ═══════════════ ⑥ 幸运转盘 ═══════════════ */
let wheelRot = 0, spinning = false;
function wheelSVG(prizes, rot){
  const R = 150, cx = 170, cy = 170, n = Math.max(prizes.length, 1), seg = 360 / n;
  const cols = ['#F3E7C6','#E9E7F4','#DFE9D8','#EFE3CB','#E4E1F0','#DCE7F0','#EFDCD6','#E8DCB3'];
  let parts = '';
  prizes.forEach((p,i) => {
    const a0 = (i*seg - 90) * Math.PI/180, a1 = ((i+1)*seg - 90) * Math.PI/180;
    const x0 = cx + R*Math.cos(a0), y0 = cy + R*Math.sin(a0), x1 = cx + R*Math.cos(a1), y1 = cy + R*Math.sin(a1);
    const large = seg > 180 ? 1 : 0;
    parts += '<path d="M' + cx + ' ' + cy + ' L' + x0.toFixed(1) + ' ' + y0.toFixed(1) + ' A' + R + ' ' + R + ' 0 ' + large + ' 1 ' +
      x1.toFixed(1) + ' ' + y1.toFixed(1) + ' Z" fill="' + cols[i % cols.length] + '" stroke="#E3D8C1" stroke-width="1.5"/>';
    const mid = (i*seg + seg/2 - 90) * Math.PI/180;
    const lx = cx + R*0.63*Math.cos(mid), ly = cy + R*0.63*Math.sin(mid);
    /* 按扇区宽度自动换行，避免长奖项名称越过扇区边界 */
    const labelChars = Array.from(String(p.name || ''));
    const fontSize = n > 10 ? 10 : n > 7 ? 11 : 13;
    const chord = 2 * R * 0.63 * Math.sin((seg * Math.PI / 180) / 2);
    const maxChars = Math.max(2, Math.floor(chord / (fontSize * 1.08)));
    const maxLines = 4;
    const lines = [];
    for(let j = 0; j < labelChars.length && lines.length < maxLines; j += maxChars){
      lines.push(labelChars.slice(j, j + maxChars).join(''));
    }
    if(labelChars.length > maxChars * maxLines){
      const last = Array.from(lines[maxLines - 1]);
      last[last.length - 1] = '…';
      lines[maxLines - 1] = last.join('');
    }
    const lineHeight = fontSize * 1.12;
    const firstY = -((lines.length - 1) * lineHeight) / 2;
    const tspans = lines.map((line,j) =>
      '<tspan x="0" y="' + (firstY + j * lineHeight).toFixed(1) + '">' + esc(line) + '</tspan>'
    ).join('');
    parts += '<g transform="translate(' + lx.toFixed(1) + ' ' + ly.toFixed(1) + ') rotate(' + (i*seg + seg/2) + ')">' +
      '<title>' + esc(p.name) + '</title>' +
      '<text text-anchor="middle" dominant-baseline="middle" font-size="' + fontSize + '" font-weight="700" fill="#241F2E">' + tspans + '</text></g>';
  });
  return '<svg viewBox="0 0 340 340" class="wheel-svg">' +
    '<g style="transform-box:view-box;transform-origin:170px 170px;transform:rotate(' + rot + 'deg);transition:transform 4s cubic-bezier(.16,.72,.25,1)">' +
    '<circle cx="170" cy="170" r="' + R + '" fill="#FFFDF7"/>' + parts +
    '<circle cx="170" cy="170" r="' + R + '" fill="none" stroke="#B08A3C" stroke-width="5"/></g>' +
    '<circle cx="170" cy="170" r="30" fill="#FFFDF7" stroke="#B08A3C" stroke-width="3"/>' +
    '<text x="170" y="177" text-anchor="middle" font-size="15" font-weight="800" fill="#3C3A70">学院</text>' +
    '<path d="M170 2 l11 22 h-22 z" fill="#B08A3C"/></svg>';
}
function renderWheel(){
  const list = data.groups.filter(g => !g.archived);
  const partSel = '<select id="drawTarget" style="height:50px;border:1px solid var(--line);border-radius:12px;padding:0 14px;font-size:16px;font-family:inherit;background:#fff">' +
    list.map(g => '<option value="' + g.id + '">' + esc(g.name) + '（本轮 ' + fmtPts(cyclePts(g.id)) + ' 分）</option>').join('') + '</select>';
  const prizeRows = data.prizes.length ? data.prizes.map(p =>
    '<div class="rank-row"><div style="flex:1;min-width:0"><div class="rank-name">' + esc(p.name) + '</div>' +
    '<div class="rank-meta">消耗本轮个人分 ' + fmtPts(p.cost) + ' 分' + (p.honor > 0 ? ' · 额外奖励金币 +' + fmtPts(p.honor) + '（' + (p.scope === 'all' ? '全组每人' : '随机 1 人') + '）' : '') + '</div></div>' +
    '<button class="btn btn-sm" data-act="editPrize" data-id="' + p.id + '">编辑</button>' +
    '<button class="btn btn-sm btn-danger" data-act="delPrize" data-id="' + p.id + '">删除</button></div>').join('')
    : emptyState('还没有转盘奖项','新增奖项并设置所需消耗积分，就可以开始抽奖了','','');
  const draws = data.draws.slice().sort((a,b) => b.ts - a.ts);
  const drawTable = draws.length ? '<div class="table-wrap"><table class="table"><thead><tr>' +
    '<th>时间</th><th>参与对象</th><th>奖项</th><th class="num">消耗个人分</th><th>金币奖励</th></tr></thead><tbody>' +
    draws.map(d => '<tr><td>' + fmtTime(d.ts) + '</td><td class="name">' + esc(d.groupName) + '</td><td>' + esc(d.prizeName) + '</td>' +
      '<td class="num">' + fmtPts(d.cost) + '</td><td>' + (d.honor ? '全组各 +' + fmtPts(d.honor) + ' 分' : '—') + '</td></tr>').join('') +
    '</tbody></table></div>' : emptyState('还没有抽奖记录','抽奖结果会自动保存到存档','','');
  return '<div class="notice">' + svg(I.wheel) + '<div>转盘消耗<b>本轮小组分</b>（＝组内个人分总和，换周期会清零）。' +
    '多人小组和独立小队都能参与；奖项可自定义消耗分数，也可以设置「奖励金币」，让弱组同学也有收获。</div></div>' +
  '<div class="card card--scroll"><div class="card-head"><div>' +
    '<h3 class="card-title">' + svg(I.wheel) + '幸运转盘</h3><p class="card-sub">选择参与对象，点击转动</p></div>' +
    '<button class="btn btn-primary" data-act="newPrize">' + svg(I.plus) + '新增奖项</button></div>' +
    '<div class="wheel-layout"><div class="wheel-stage">' +
      wheelSVG(data.prizes, wheelRot) +
      '<div class="field" style="width:100%;max-width:340px">' + partSel + '</div>' +
      '<button class="btn btn-primary btn-lg btn-block" style="max-width:340px" data-act="spin" id="spinBtn">' + svg(I.sparkle) + '转动转盘</button>' +
      '<div class="muted" style="font-size:13.5px;text-align:center">消耗积分 = 抽中奖项所需积分</div>' +
    '</div><div>' +
      '<h4 style="margin:0 0 14px;font-size:17px;color:var(--ink);font-weight:800">奖项设置（' + data.prizes.length + ' 项）</h4>' + prizeRows +
    '</div></div></div>' +
  '<div class="card card--scroll"><div class="card-head"><h3 class="card-title">' + svg(I.archive) + '抽奖记录（永久留存）</h3></div>' + drawTable + '</div>';
}

/* ═══════════════ ⑦ 许愿池 ═══════════════ */
function wishRoundName(w){
  const r = w.drawnRoundId ? data.rounds.find(x => x.id === w.drawnRoundId) : null;
  return r ? r.name : '';
}
function wishCardHTML(w, teacher){
  const s = stud(w.sid) || {name:'—'};
  const isDone = w.status === 'done';
  const status = isDone ? '<span class="tag t-green">已兑现</span>' :
                 w.status === 'doing' ? '<span class="tag t-amber">兑现中</span>' : '<span class="tag t-gray">待处理</span>';
  const ribbon = w.drawn ? '<span class="wish-ribbon">' + svg(I.sparkle) + '本轮心愿</span>' : '';
  const drawnNote = w.drawn && w.drawnAt
    ? '<div class="impact">本轮心愿 · 抽中时间：' + fmtTime(w.drawnAt) + (wishRoundName(w) ? ' · ' + esc(wishRoundName(w)) : '') + '</div>' : '';
  const acts = teacher ? '<div class="draw-actions">' +
      (w.drawn && !isDone ? '<button class="btn btn-sm btn-gold" data-act="wishUndraw" data-id="' + w.id + '">' + svg(I.refresh) + '放回许愿池</button>' : '') +
      (!isDone ? '<button class="btn btn-sm" data-act="wishDoing" data-id="' + w.id + '">标记兑现中</button>' +
        '<button class="btn btn-sm btn-primary" data-act="wishDone" data-id="' + w.id + '">标记已兑现</button>' : '') +
      '<button class="btn btn-sm" data-act="wishReply" data-id="' + w.id + '">回复</button></div>' : '';
  return '<div class="wish-card' + (w.drawn && !isDone ? ' is-drawn' : '') + '"><div class="wish-head">' +
    '<div><b style="font-size:17px;color:var(--ink)">' + esc(s.name) + '</b>' +
    '<span class="muted" style="font-size:13.5px;margin-left:10px">' + fmtTime(w.ts) + ' · ' + esc(w.source === 'student' ? '学生端提交' : '班主任代录') + '</span></div>' +
    '<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">' + ribbon + status + '</div></div>' +
    '<div class="wish-text">' + esc(w.text) + '</div>' +
    drawnNote +
    (w.reply ? '<div class="impact">班主任回复：' + esc(w.reply) + (w.doneAt ? '<br>兑现时间：' + fmtTime(w.doneAt) : '') + '</div>' : '') +
    '<div style="margin-top:12px">' + acts + '</div></div>';
}
function wishPool(){
  return data.wishes.filter(w => w.status !== 'done' && !w.drawn);
}
function drawnWishes(){
  return data.wishes.filter(w => w.drawn && w.status !== 'done').sort((a,b) => (b.drawnAt || 0) - (a.drawnAt || 0));
}
function renderWishes(){
  const teacher = mode === 'teacher';
  const sid = currentStudentId;
  /* 学生端只看自己的愿望，避免看到全班同学的愿望 */
  if(!teacher && (!sid || !stud(sid))){
    return '<div class="notice">' + svg(I.eye) + '<div>请先到「学生中心」选一下自己的名字，就能提交和查看自己的愿望。</div></div>' +
      '<div class="card">' + emptyState('还没有选择你的名字', '到「学生中心」选择姓名后，这里会显示你自己的愿望', '', '') + '</div>';
  }
  const scope = teacher ? data.wishes : data.wishes.filter(w => w.sid === sid);
  const ws = scope.slice().sort((a,b) => {
    const ad = (a.drawn && a.status !== 'done') ? 1 : 0, bd = (b.drawn && b.status !== 'done') ? 1 : 0;
    if(ad !== bd) return bd - ad;
    if(ad && bd) return (b.drawnAt || 0) - (a.drawnAt || 0);
    return b.ts - a.ts;
  });
  const notDone = scope.filter(w => w.status !== 'done');
  const doneCnt = scope.filter(w => w.status === 'done').length;
  const pool = notDone.filter(w => !w.drawn);
  const drawn = notDone.filter(w => w.drawn).sort((a,b) => (b.drawnAt || 0) - (a.drawnAt || 0));
  const lastDrawn = scope.filter(w => w.drawnAt).sort((a,b) => b.drawnAt - a.drawnAt)[0];

  const drawCard = !teacher ? '' :
    '<div class="card draw-card">' +
      '<div class="card-head"><div>' +
        '<h3 class="card-title">' + svg(I.sparkle) + '抽取本轮心愿</h3>' +
        '<p class="card-sub">从待兑现的愿望里随机抽 1 条，作为本轮集中兑现的心愿</p></div>' +
        '<button class="btn btn-gold btn-lg" data-act="drawWish">' + svg(I.sparkle) + '抽取心愿</button>' +
      '</div>' +
      '<div class="draw-stats">' +
        '<div class="draw-stat gold"><div class="k">可抽取</div><div class="v">' + pool.length + '<small style="font-size:15px"> 条</small></div></div>' +
        '<div class="draw-stat"><div class="k">本轮心愿</div><div class="v">' + drawn.length + '<small style="font-size:15px"> 条</small></div></div>' +
        '<div class="draw-stat"><div class="k">已兑现</div><div class="v">' + doneCnt + '<small style="font-size:15px"> 条</small></div></div>' +
      '</div>' +
      (lastDrawn ? '<p class="muted" style="margin:0">最近一次抽中：<b>' + esc((stud(lastDrawn.sid) || {}).name || '—') + '</b>「' +
        esc(String(lastDrawn.text).slice(0, 24)) + (String(lastDrawn.text).length > 24 ? '…' : '') + '」 · ' + fmtTime(lastDrawn.drawnAt) + '</p>' : '') +
      '<p class="muted" style="margin:12px 0 0">每抽中一条，它就会退出可抽取池，不会重复抽到同一条；' +
        '抽中后可以「标记已兑现」，也可以「放回许愿池」让它重新参与抽取。抽取与兑现记录永久留存。</p>' +
      (drawn.length || (notDone.length && !pool.length) ?
        '<div class="draw-actions" style="margin-top:16px">' +
          (drawn.length ? '<button class="btn btn-sm" data-act="wishUndrawAll">' + svg(I.refresh) + '把本轮心愿全部放回许愿池</button>' : '') +
          (notDone.length && !pool.length ? '<span class="muted" style="font-size:14px">待兑现的 ' + notDone.length + ' 条都已经抽过了，先兑现或放回几条才能继续抽。</span>' : '') +
        '</div>' : '') +
    '</div>';

  const drawnSection = (!teacher || !drawn.length) ? '' :
    '<div class="card card--scroll"><div class="card-head"><div>' +
      '<h3 class="card-title">' + svg(I.crown) + '本轮心愿（待兑现 ' + drawn.length + ' 条）</h3>' +
      '<p class="card-sub">这些是被抽中的愿望，兑现后会自动从本区移出并留档</p></div></div>' +
      drawn.map(w => wishCardHTML(w, true)).join('') +
    '</div>';

  const history = scope.filter(w => w.drawnAt).sort((a,b) => b.drawnAt - a.drawnAt);
  const histTable = history.length
    ? '<div class="table-wrap"><table class="table"><thead><tr><th>抽中时间</th><th>学生</th><th>愿望内容</th><th>轮次</th><th>状态</th></tr></thead><tbody>' +
      history.map(w => '<tr><td>' + fmtTime(w.drawnAt) + '</td><td class="name">' + esc((stud(w.sid) || {}).name || '—') + '</td>' +
        '<td>' + esc(String(w.text).slice(0, 40)) + (String(w.text).length > 40 ? '…' : '') + '</td>' +
        '<td>' + esc(wishRoundName(w) || '—') + '</td>' +
        '<td>' + (w.status === 'done' ? '<span class="tag t-green">已兑现</span>' : w.status === 'doing' ? '<span class="tag t-amber">兑现中</span>' : '<span class="tag t-gold">待兑现</span>') + '</td></tr>').join('') +
      '</tbody></table></div>'
    : emptyState('还没有抽取记录', '点上面的「抽取心愿」按钮抽一条愿望吧', '', '');
  const histCard = !teacher ? '' :
    '<div class="card card--scroll"><div class="card-head"><div>' +
      '<h3 class="card-title">' + svg(I.archive) + '心愿抽取记录（永久留存 ' + history.length + ' 条）</h3>' +
      '<p class="card-sub">只增不删，可随「备份」一起导出</p></div></div>' + histTable + '</div>';

  return '<div class="notice">' + svg(I.wish) + '<div>许愿池里可以放学生的小心愿（例如「本周不迟到」「换一次座位」「和同桌一起做值日」）。' +
    '班主任查看后标记兑现状态，兑现时间自动留档。' +
    (teacher ? '还可以在每轮 PK 结束时「抽取心愿」，随机抽 1 条作为本轮集中兑现的愿望。'
             : '被抽中的愿望会带上金色「本轮心愿」标记，兑现后记得来这条看结果。') + '</div></div>' +
  drawCard +
  drawnSection +
  '<div class="card' + (teacher ? '' : ' card--scroll') + '"><div class="card-head"><div>' +
    '<h3 class="card-title">' + svg(I.wish) + (teacher ? '愿望池' : '我的愿望') + '</h3>' +
    '<p class="card-sub">待兑现 ' + notDone.length + ' 条 · 已兑现 ' + doneCnt + ' 条' +
      (teacher ? ' · 其中本轮心愿 ' + drawn.length + ' 条' : '') + '</p></div>' +
    (teacher ? '<button class="btn btn-primary" data-act="newWish">' + svg(I.plus) + '代学生录入愿望</button>' : '') + '</div>' +
    (ws.length ? ws.map(w => wishCardHTML(w, teacher)).join('')
      : emptyState(teacher ? '愿望池还是空的' : '我还没有提交过愿望',
          teacher ? '学生可以在「学生中心」提交愿望，你也可以直接代录入' : '到「学生中心」写下自己的小心愿吧', '', '')) +
  '</div>' +
  histCard;
}

/* ═══════════════ ⑧ 存档与统计 ═══════════════ */
const filters = {kind:'all', roundId:'all', sid:'all', from:'', to:''};
let recLimit = 60;
function allRecords(){
  const list = [];
  data.records.forEach(r => list.push({id:r.id, ts:r.ts, kind:'score', dim:r.dim, delta:r.delta,
    reason:r.reason, sid:r.sid, gid:r.gid, roundId:r.roundId, raw:r}));
  data.redeems.forEach(r => list.push({id:r.id, ts:r.ts, kind:'redeem', delta:r1(-r.cost), reason:'兑换商品：' + r.name,
    sid:r.sid, gid:null, roundId:null, raw:r}));
  data.draws.forEach(r => list.push({id:r.id, ts:r.ts, kind:'draw', delta:r1(-r.cost), reason:'转盘抽奖：' + r.prizeName,
    sid:null, gid:r.gid, roundId:r.roundId, raw:r}));
  return list.sort((a,b) => b.ts - a.ts);
}
const recTitle = rec => (rec.kind === 'score' ? '加减分' : rec.kind === 'redeem' ? '商品兑换' : '转盘抽奖') + ' · ' + rec.reason;
function filteredRecords(){
  return allRecords().filter(r => {
    if(filters.kind !== 'all' && r.kind !== filters.kind) return false;
    if(filters.roundId !== 'all'){ if(r.roundId !== filters.roundId) return false; }
    if(filters.sid !== 'all' && r.sid !== filters.sid) return false;
    if(filters.from && r.ts < new Date(filters.from + 'T00:00:00').getTime()) return false;
    if(filters.to && r.ts > new Date(filters.to + 'T23:59:59').getTime()) return false;
    return true;
  });
}
function renderArchive(){
  const rows = filteredRecords();
  const shown = rows.slice(0, recLimit);
  const table = '<div class="table-wrap"><table class="table"><thead><tr>' +
    '<th>时间</th><th>类型</th><th>对象</th><th>积分体系</th><th class="num">分值</th><th>事由</th><th>操作</th></tr></thead><tbody>' +
    shown.map(r => {
      const who = r.sid ? ((stud(r.sid)||{}).name || '—') : (r.gid ? ((grp(r.gid)||{}).name || '—') : '—');
      const kindTag = r.kind === 'score' ? '<span class="tag t-blue">加减分</span>' : r.kind === 'redeem' ? '<span class="tag t-gold">商品兑换</span>' : '<span class="tag t-lilac">转盘抽奖</span>';
      return '<tr><td>' + fmtTime(r.ts) + '</td><td>' + kindTag + '</td><td class="name">' + esc(who) + '</td>' +
        '<td>' + (r.kind === 'score' ? '<span class="tag ' + dimTag(r.dim) + '">' + dimName(r.dim) + '</span>' : '<span class="muted">—</span>') + '</td>' +
        '<td class="num" style="font-weight:800;color:' + (r.delta >= 0 ? 'var(--success)' : 'var(--danger)') + '">' + (r.delta > 0 ? '+' : '') + fmtPts(r.delta) + '</td>' +
        '<td>' + esc(r.reason || '') + '</td>' +
        '<td>' + (r.kind === 'score' ? '<button class="btn btn-sm" data-act="reverse" data-id="' + r.id + '">冲正</button>' : '<span class="muted">留存</span>') + '</td></tr>';
    }).join('') + '</tbody></table></div>';
  const opt = (v,t,cur) => '<option value="' + v + '"' + (v === cur ? ' selected' : '') + '>' + t + '</option>';
  const bar = '<div class="form-grid" style="margin-bottom:18px">' +
    '<label class="field">类型<select data-act="flt" data-k="kind">' + opt('all','全部',filters.kind) + opt('score','加减分',filters.kind) + opt('redeem','商品兑换',filters.kind) + opt('draw','转盘抽奖',filters.kind) + '</select></label>' +
    '<label class="field">轮次<select data-act="flt" data-k="roundId">' + opt('all','全部轮次',filters.roundId) +
      data.rounds.slice().sort((a,b) => b.seq - a.seq).map(x => opt(x.id, x.name, filters.roundId)).join('') + '</select></label>' +
    '<label class="field">学生<select data-act="flt" data-k="sid">' + opt('all','全部学生',filters.sid) +
      data.students.map(s => opt(s.sid, s.name, filters.sid)).join('') + '</select></label>' +
    '<label class="field">开始日期<input type="date" value="' + filters.from + '" data-act="flt" data-k="from"></label>' +
    '<label class="field">结束日期<input type="date" value="' + filters.to + '" data-act="flt" data-k="to"></label>' +
    '<label class="field">操作<button class="btn" data-act="clearFlt">清空筛选</button></label></div>';

  /* 期末统计：按小组 + 按学生 */
  const grpStats = data.groups.map(g => {
    const ms = members(g.id);
    const allRoundPts = data.rounds.reduce((a,r) => {
      if(r.status === 'active') return a + cyclePts(g.id, r.id);
      const snap = (r.snapshot || []).find(x => x.gid === g.id);
      return a + (snap ? r1(snap.pts) : 0);
    }, 0);
    return {g, size:ms.length, cur:cyclePts(g.id), all:r1(allRoundPts),
      honor: sum(ms, m => honorOf(m.sid)),
      draws: data.draws.filter(d => d.gid === g.id).length,
      redeems: data.redeems.filter(x => ms.some(m => m.sid === x.sid)).length};
  });
  const grpTable = '<div class="table-wrap"><table class="table"><thead><tr><th>小组 / 小队</th><th>类型</th><th class="num">人数</th>' +
    '<th class="num">本轮小组分</th><th class="num">累计小组分</th><th class="num">金币合计</th><th class="num">抽奖次数</th><th class="num">兑换次数</th></tr></thead><tbody>' +
    grpStats.map(x => '<tr><td class="name">' + esc(x.g.name) + '</td><td>' + typeName(x.g.type) + (x.g.archived ? ' · 已解散' : '') + '</td><td class="num">' + x.size + '</td>' +
      '<td class="num">' + fmtPts(x.cur) + '</td><td class="num">' + fmtPts(x.all) + '</td><td class="num">' + fmtPts(x.honor) + '</td>' +
      '<td class="num">' + x.draws + '</td><td class="num">' + x.redeems + '</td></tr>').join('') + '</tbody></table></div>';
  const stuStats = data.students.map(s => ({s,
    cycle:cycleOfStudent(s.sid), honor:honorOf(s.sid), honorAll:honorEarned(s.sid), personal:personalOf(s.sid),
    redeems:data.redeems.filter(x => x.sid === s.sid).length,
    draws:data.draws.filter(d => members(d.gid).some(m => m.sid === s.sid)).length}));
  const stuTable = '<div class="table-wrap"><table class="table"><thead><tr><th>学号</th><th>姓名</th><th>所在小组</th>' +
    '<th class="num">本轮个人分</th><th class="num">金币余额</th><th class="num">金币累计获得</th><th class="num">个人分累计</th>' +
    '<th class="num">兑换次数</th><th class="num">参与中奖</th></tr></thead><tbody>' +
    stuStats.map(x => '<tr><td>' + x.s.sid + '</td><td class="name">' + esc(x.s.name) + '</td><td>' + esc(groupName(x.s.sid)) + '</td>' +
      '<td class="num">' + fmtPts(x.cycle) + '</td><td class="num">' + fmtPts(x.honor) + '</td><td class="num">' + fmtPts(x.honorAll) + '</td>' +
      '<td class="num">' + fmtPts(x.personal) + '</td><td class="num">' + x.redeems + '</td><td class="num">' + x.draws + '</td></tr>').join('') + '</tbody></table></div>';

  const roundRows = data.rounds.slice().sort((a,b) => b.seq - a.seq).map(r => {
    const champ = r.status === 'active' ? rankList('team', r)[0] : (r.snapshot || []).filter(x => x.type === 'team')[0];
    return '<tr><td class="name">' + esc(r.name) + '</td><td>' + fmtTime(r.startAt) + '</td>' +
      '<td>' + (r.closedAt ? fmtTime(r.closedAt) : '<span class="tag t-blue">进行中</span>') + '</td>' +
      '<td>' + (champ ? esc(champ.name) + '（' + fmtPts(champ.pts) + ' 分）' : '—') + '</td>' +
      '<td>' + (r.status === 'active' ? '<span class="muted">进行中</span>' : '<span class="tag t-green">已存档</span>') + '</td>' +
      '<td>' + (r.status === 'active'
        ? '<span class="muted" style="font-size:13px">进行中不可删</span>'
        : '<button class="btn btn-sm btn-danger" data-act="delRound" data-id="' + r.id + '">删除该周期</button>') + '</td></tr>';
  }).join('');

  return '<div class="notice">' + svg(I.archive) + '<div><b>存档说明：</b>所有积分增减、转盘抽奖、商品兑换记录均为永久存档，不提供删除。' +
    '若发现误操作，请在记录上点「冲正」，系统会写入一条金额相反的记录，原始记录同样保留，账目可追溯。' +
    '转盘抽奖与商品兑换属于消费，不参与冲正。</div></div>' +
  '<div class="card card--scroll"><div class="card-head"><div>' +
    '<h3 class="card-title">' + svg(I.file) + '全部存档记录</h3>' +
    '<p class="card-sub">共 ' + rows.length + ' 条（全部存档 ' + allRecords().length + ' 条）· 可按轮次与时间段筛选</p></div>' +
    '<div style="display:flex;gap:10px;flex-wrap:wrap">' +
      '<button class="btn" data-act="expRecords">' + svg(I.download) + '导出记录 CSV</button>' +
      '<button class="btn" data-act="expStats">' + svg(I.download) + '导出统计 CSV</button>' +
    '</div></div>' + bar +
    (rows.length ? table + (rows.length > recLimit ? '<div style="text-align:center;margin-top:16px"><button class="btn" data-act="moreRec">显示更多</button></div>' : '')
      : emptyState('没有符合条件的记录','换个筛选条件试试','','')) +
  '</div>' +
  '<div class="card card--scroll"><div class="card-head"><h3 class="card-title">' + svg(I.trophy) + '期末统计 · 按小组 / 小队</h3>' +
    '<span class="muted" style="font-size:13.5px">累计 PK 含已存档轮次</span></div>' + grpTable + '</div>' +
  '<div class="card card--scroll"><div class="card-head"><h3 class="card-title">' + svg(I.users) + '期末统计 · 按学生</h3></div>' + stuTable + '</div>' +
  '<div class="card card--scroll"><div class="card-head"><div>' +
    '<h3 class="card-title">' + svg(I.refresh) + 'PK 轮次管理</h3>' +
    '<p class="card-sub">支持 1~2 周一键重置清零，开启新一轮 PK；旧成绩自动归档</p></div>' +
    '<button class="btn btn-primary" data-act="resetRound">' + svg(I.refresh) + '重置并开启新一轮</button></div>' +
    '<div class="table-wrap"><table class="table"><thead><tr><th>轮次</th><th>开始时间</th><th>结束时间</th><th>多人小组榜首</th><th>状态</th><th>操作</th></tr></thead><tbody>' +
    roundRows + '</tbody></table></div></div>';
}

/* ═══════════════ ⑨ 设置 ═══════════════ */
function renderSettings(){
  const st = settings();
  return '<div class="card card--scroll"><div class="card-head"><h3 class="card-title">' + svg(I.gear) + '基本信息</h3></div>' +
    '<div class="form-grid">' +
      '<label class="field">班级名称<input id="setClass" value="' + esc(st.className) + '"></label>' +
      '<label class="field">学期名称<input id="setTerm" value="' + esc(st.termName) + '"></label>' +
      '<label class="field">PK 轮次周期<select id="setWeeks">' +
        '<option value="1"' + (st.cycleWeeks === 1 ? ' selected' : '') + '>1 周</option>' +
        '<option value="2"' + (st.cycleWeeks === 2 ? ' selected' : '') + '>2 周</option>' +
        '<option value="3"' + (st.cycleWeeks === 3 ? ' selected' : '') + '>3 周</option>' +
        '<option value="4"' + (st.cycleWeeks === 4 ? ' selected' : '') + '>4 周</option></select></label>' +
    '</div>' +
    '<div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:8px">' +
      '<button class="btn btn-primary" data-act="saveSet">' + svg(I.check) + '保存设置</button>' +
      '<button class="btn" data-act="changePassword">' + svg(I.key) + '修改班主任密码</button>' +
    '</div></div>' +
  '<div class="card card--scroll"><div class="card-head"><div>' +
    '<h3 class="card-title">' + svg(I.star) + '快捷加减分理由</h3>' +
    '<p class="card-sub">加减分弹窗里的一键选项，可按班级习惯增删</p></div></div>' +
    '<div class="grid g2">' +
      '<div><b style="color:var(--ink)">加分项</b><div class="reason-grid" style="margin:12px 0">' +
        st.plusReasons.map((r,i) => '<span class="chip">' + esc(r) + '<span class="x" data-act="delReason" data-k="plusReasons" data-i="' + i + '">&times;</span></span>').join('') +
      '</div><div style="display:flex;gap:10px"><input class="field" id="newPlus" placeholder="新增加分理由" style="flex:1;height:46px;border:1px solid var(--line);border-radius:12px;padding:0 14px;font-size:15px;font-family:inherit">' +
        '<button class="btn" data-act="addReason" data-k="plusReasons">添加</button></div></div>' +
      '<div><b style="color:var(--ink)">减分项</b><div class="reason-grid" style="margin:12px 0">' +
        st.minusReasons.map((r,i) => '<span class="chip">' + esc(r) + '<span class="x" data-act="delReason" data-k="minusReasons" data-i="' + i + '">&times;</span></span>').join('') +
      '</div><div style="display:flex;gap:10px"><input class="field" id="newMinus" placeholder="新增减分理由" style="flex:1;height:46px;border:1px solid var(--line);border-radius:12px;padding:0 14px;font-size:15px;font-family:inherit">' +
        '<button class="btn" data-act="addReason" data-k="minusReasons">添加</button></div></div>' +
    '</div></div>' +
  '<div class="card card--scroll"><div class="card-head"><div>' +
    '<h3 class="card-title">' + svg(I.users) + '学生名单</h3>' +
    '<p class="card-sub">当前 ' + data.students.length + ' 名学生 · ' + data.groups.filter(g => g.type === 'team').length +
    ' 个多人小组 + ' + data.groups.filter(g => g.type === 'solo').length + ' 支独立小队</p></div>' +
    '<div style="display:flex;gap:10px;flex-wrap:wrap">' +
      '<button class="btn btn-primary" data-act="importRoster">' + svg(I.upload) + '上传花名册表格</button>' +
      '<button class="btn" data-act="loadRoster">' + svg(I.edit) + '粘贴名单</button>' +
      '<button class="btn" data-act="avatar">' + svg(I.camera) + '学生头像</button>' +
    '</div></div>' +
    '<div class="notice" style="margin:16px 0">' + svg(I.keypad) + '<div>' +
      '<b>可以直接在下面表格里改分数。</b>把某个分数改成你要的数字，然后点表格上方或下方的「<b>保存表格改动</b>」，' +
      '系统会自动补写差额记录（差值）来达成目标分值。<b>原始记录全部保留</b>，随时可查。<br>' +
      '「清零」按钮会把该生<b>三个分数全部归零</b>（同样以补写冲正的方式，记录不删）。' +
      '分值支持 1 位小数。</div></div>' +
    '<div style="display:flex;gap:10px;flex-wrap:wrap;margin-bottom:14px">' +
      '<button class="btn btn-primary" data-act="saveGrid">' + svg(I.check) + '保存表格改动</button>' +
      '<button class="btn" data-act="gridReset">' + svg(I.refresh) + '撤销未保存的改动</button>' +
      '<span id="gridDirty" class="muted" style="align-self:center;font-size:14.5px"></span>' +
    '</div>' +
    '<div class="table-wrap"><table class="table"><thead><tr>' +
      '<th style="width:74px">学号</th><th>姓名</th><th>所在小组</th>' +
      '<th class="num" style="width:118px">个人分（本轮）</th>' +
      '<th class="num" style="width:118px">金币</th>' +
      '<th style="width:100px">操作</th></tr></thead><tbody>' +
    data.students.map(s => { const g = grp(s.groupId);
      const z = cycleOfStudent(s.sid) === 0 && honorOf(s.sid) === 0;
      return '<tr data-row="' + s.sid + '"><td>' + s.sid + '</td>' +
        '<td class="name">' + esc(s.name) + (s.avatar ? ' <img class="avatar" src="' + s.avatar + '" alt="" style="width:22px;height:22px">' : '') + '</td>' +
        '<td>' + esc(g ? g.name : '未分组') + '</td>' +
        '<td><input class="grid-input" data-grid="personal" data-sid="' + s.sid + '" type="number" step="0.1" value="' + fmtPts(personalOf(s.sid)) + '"></td>' +
        '<td><input class="grid-input" data-grid="honor" data-sid="' + s.sid + '" type="number" step="0.1" value="' + fmtPts(honorOf(s.sid)) + '"></td>' +
        '<td><button class="btn btn-sm" data-act="setScore" data-sid="' + s.sid + '">设定</button>' +
        '<button class="btn btn-sm" data-act="zeroStu" data-sid="' + s.sid + '"' + (z ? ' disabled' : '') + ' style="color:var(--danger)">清零</button></td></tr>';
    }).join('') +
    '</tbody></table></div>' +
    '<div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:14px">' +
      '<button class="btn btn-primary" data-act="saveGrid">' + svg(I.check) + '保存表格改动</button>' +
      '<button class="btn btn-danger" data-act="zeroAll">' + svg(I.eraser) + '全班所有学生清零</button>' +
    '</div></div>' +
  '<div class="card card--scroll"><div class="card-head"><h3 class="card-title">' + svg(I.lock) + '权限说明</h3></div>' +
    '<div class="impact">' +
      '· <b>班主任模式</b>：可加减分、管理小组、商城、转盘、许愿池与全部数据，当前即为该模式。日常最常用的是「<b>快速加分台</b>」：<br>' +
      '&nbsp;&nbsp;– <b>只要填一个数字</b>（默认同时记「个人分 + 金币」，支持 1 位小数），然后点学生卡片就直接记分，不用再确认，也不用填事由；<br>' +
      '&nbsp;&nbsp;– 想只记一套体系，点掉另一个即可；想改事由、整组一键、上传表格、多选批量，展开「<b>更多设置</b>」；<br>' +
      '&nbsp;&nbsp;– 「整组一键」可以一次给整组计分：给组内每人各记一份个人分，小组分自动加总；<br>' +
      '&nbsp;&nbsp;– 点卡片右上角「+」打开完整面板，可单独为该生选择体系、分值与自定义事由；<br>' +
      '&nbsp;&nbsp;– 误点随时可「撤回」：撤回不会删除原记录，而是补写一条反向的冲正记录。<br>' +
      '· <b>两条账互不影响</b>：点「开启新一轮」时，<b>个人分会清零重新开始</b>（小组分随之归零）；' +
      '「金币」是学生已拥有的资产，<b>永不清零</b>，换周期也不会消失。<br>' +
      '· <b>学生查看端</b>：网页打开时默认进入此模式，只能查看自己的积分、商城商品、自己的愿望与自己提交愿望，' +
      '所有管理入口都会隐藏；返回班主任模式需要服务器验证的密码。<br>' +
      '· <b>班主任密码</b>只保存为服务器上的加盐密码哈希，浏览器源码中不包含密码，也不会把密码发到数据表里。' +
    '</div></div>' +
  '<div class="card card--scroll"><div class="card-head"><h3 class="card-title">' + svg(I.archive) + '数据管理</h3></div>' +
    '<div style="display:flex;gap:12px;flex-wrap:wrap">' +
      '<button class="btn" data-act="exportAll">' + svg(I.download) + '导出完整备份（JSON）</button>' +
      '<button class="btn" data-act="importAll">' + svg(I.upload) + '导入备份</button>' +
      '<button class="btn" data-act="readonlyCopy">' + svg(I.file) + '生成只读离线副本</button>' +
      '<button class="btn" data-act="importScore">' + svg(I.chart) + '上传表格批量加分</button>' +
      '<button class="btn" data-act="importRoster">' + svg(I.users) + '上传花名册表格</button>' +
      '<button class="btn" data-act="loadRoster">' + svg(I.edit) + '粘贴名单</button>' +
      '<button class="btn btn-danger" data-act="wipe">' + svg(I.trash) + '清空全部数据</button>' +
    '</div>' +
    '<div class="impact" style="margin-top:16px">数据保存在这台电脑的当前浏览器里，换电脑或换浏览器不会同步；' +
    '上班用电脑与家里电脑的数据彼此独立，建议定期点「导出完整备份」留一份存档文件。<br>' +
    '表格导入支持 <b>.xlsx / .csv / .tsv</b>，也可以直接在 Excel 里框选复制、粘贴到导入框；' +
    '每次导入都会自动先导出一份回滚备份，导入后还可以一键撤回。分值支持 1 位小数。</div></div>';
}

/* ═══════════════ ⑩ 学生查看端（只读）═══════════════ */
function renderStudent(){
  const sid = currentStudentId;
  if(!sid || !stud(sid)){
    return '<div class="card"><div class="card-head"><div>' +
      '<h3 class="card-title">' + svg(I.eye) + '学生中心</h3>' +
      '<p class="card-sub">请先选择自己的名字，查看个人分、金币余额、可兑换礼物和许愿池</p></div></div>' +
      '<div class="field" style="max-width:360px"><label>我是</label>' +
      '<select data-act="pickStu">' + '<option value="">请选择姓名…</option>' +
      data.students.map(s => '<option value="' + s.sid + '">' + esc(s.name) + '</option>').join('') + '</select></div>' +
      '<div class="impact" style="margin-top:20px">学生端只能查看，不能修改任何积分数据；加减分、小组管理、商城与转盘设置都由班主任操作。</div>' +
    '</div>';
  }
  const s = stud(sid), g = grp(s.groupId);
  const rankAll = rankList(g && g.type === 'solo' ? 'solo' : 'team');
  const myRank = rankAll.findIndex(x => x.gid === s.groupId) + 1;
  const pRank = personalRank().findIndex(x => x.s.sid === sid) + 1;
  const shopList = data.shop.map(it => {
    const can = r1(honorOf(sid) - it.cost) >= 0;
    return '<div class="rank-row"><div style="flex:1;min-width:0"><div class="rank-name">' + esc(it.name) + '</div>' +
      '<div class="rank-meta">需要 ' + fmtPts(it.cost) + ' 金币 · ' + (can ? '我的金币够啦' : '还差 ' + fmtPts(r1(it.cost - honorOf(sid))) + ' 金币') + '</div></div>' +
      '<button class="btn btn-sm" disabled>' + (can ? '请班主任兑换' : '金币不足') + '</button></div>';
  }).join('');
  const myWishes = data.wishes.filter(w => w.sid === sid).sort((a,b) => b.ts - a.ts);
  const myRecs = allRecords().filter(r => (r.sid === sid) || (r.gid && r.gid === s.groupId && r.kind !== 'score')).slice(0, 12);
  const draws = data.draws.filter(d => d.gid === s.groupId).sort((a,b) => b.ts - a.ts).slice(0, 6);
  return '<div class="notice">' + svg(I.eye) + '<div>当前是<b>学生查看端</b>，只能查看与提交愿望，不能修改任何积分。' +
    '想看别的同学，请在上方切换姓名。</div></div>' +
  '<div class="card card--scroll"><div class="card-head"><div>' +
    '<h3 class="card-title">' + svg(I.book) + esc(s.name) + ' · 我的学院档案</h3>' +
    '<p class="card-sub">' + esc(g ? (typeName(g.type) + ' · ' + g.name) : '未分组') + ' · ' + (myRank ? (g && g.type === 'solo' ? '独立小队第 ' + myRank + ' 名' : '小组第 ' + myRank + ' 名') : '') +
    ' · 个人分第 ' + pRank + ' 名</p></div>' +
    '<div class="field" style="min-width:220px"><select data-act="pickStu">' +
      data.students.map(x => '<option value="' + x.sid + '"' + (x.sid === sid ? ' selected' : '') + '>' + esc(x.name) + '</option>').join('') + '</select></div></div>' +
    '<div class="grid g3">' +
      '<div class="stu-card"><div class="stu-meta">我为本轮小组 PK 贡献</div><div class="num" style="font-size:40px;font-weight:900;color:var(--brand)">' + fmtPts(cycleOfStudent(sid)) + '</div>' +
        '<div class="stu-meta">小组本轮共 ' + fmtPts(cyclePts(s.groupId)) + ' 分（重置会清零）</div></div>' +
      '<div class="stu-card"><div class="stu-meta">我的金币（背包）</div><div class="num" style="font-size:40px;font-weight:900;color:#6E5518">' + fmtPts(honorOf(sid)) + '</div>' +
        '<div class="stu-meta">学期不清零，用于商城兑换</div></div>' +
      '<div class="stu-card"><div class="stu-meta">我的个人分（本轮）</div><div class="num" style="font-size:40px;font-weight:900;color:#4A4478">' + fmtPts(personalOf(sid)) + '</div>' +
        '<div class="stu-meta">个人排名使用</div></div>' +
    '</div></div>' +
  '<div class="grid g2">' +
    '<div class="card"><div class="card-head"><h3 class="card-title">' + svg(I.gift) + '可兑换商品</h3></div>' +
      (data.shop.length ? shopList : '<p class="muted">老师还没有上架商品</p>') + '</div>' +
    '<div class="card"><div class="card-head"><h3 class="card-title">' + svg(I.wish) + '我要许愿</h3></div>' +
      '<label class="field">我的愿望<textarea id="wishText" placeholder="例如：这周不迟到一次 / 换到靠窗的位置 / 和好朋友一起做值日"></textarea></label>' +
      '<div style="margin-top:12px"><button class="btn btn-primary" data-act="submitWish">' + svg(I.wish) + '提交愿望</button></div>' +
      '<div style="margin-top:18px">' + (myWishes.length ? myWishes.map(w => wishCardHTML(w, false)).join('') : '<p class="muted">我还没有提交过愿望</p>') + '</div>' +
    '</div></div>' +
  '<div class="grid g2">' +
    '<div class="card"><div class="card-head"><h3 class="card-title">' + svg(I.wheel) + '我们的小队 / 小组转盘记录</h3></div>' +
      (draws.length ? draws.map(d => '<div class="rank-row"><div style="flex:1"><div class="rank-name">' + esc(d.prizeName) + '</div>' +
        '<div class="rank-meta">' + fmtTime(d.ts) + ' · 消耗 ' + fmtPts(d.cost) + ' 分</div></div></div>').join('')
        : '<p class="muted">还没有抽奖记录，小组本轮积分攒够就可以抽啦</p>') + '</div>' +
    '<div class="card"><div class="card-head"><h3 class="card-title">' + svg(I.archive) + '与我相关的记录</h3></div>' +
      (myRecs.length ? '<div class="table-wrap"><table class="table"><thead><tr><th>时间</th><th>事由</th><th class="num">分值</th></tr></thead><tbody>' +
        myRecs.map(r => '<tr><td>' + fmtTime(r.ts) + '</td><td>' + esc(r.reason) + '</td>' +
        '<td class="num" style="color:' + (r.delta >= 0 ? 'var(--success)' : 'var(--danger)') + '">' + (r.delta > 0 ? '+' : '') + fmtPts(r.delta) + '</td></tr>').join('') + '</tbody></table></div>'
        : '<p class="muted">还没有记录</p>') + '</div>' +
  '</div>';
}

const views = {
  overview: renderOverview, quick: renderQuick, score: renderScore, groups: renderGroups, ranks: renderRanks,
  shop: renderShop, games: renderGames, wheel: renderWheel, wishes: renderWishes, archive: renderArchive,
  settings: renderSettings, student: renderStudent
};
const NAV_ICON = {overview:I.home, quick:I.sparkle, score:I.scale, groups:I.users, ranks:I.trophy, shop:I.gift, games:I.sparkle,
  wheel:I.wheel, wishes:I.wish, archive:I.archive, settings:I.gear, student:I.eye};
const NAV_LABEL = {overview:'首页概览', quick:'快速加分台', score:'积分操作台', groups:'小组与小队', ranks:'排行榜', shop:'积分商城', games:'游戏中心',
  wheel:'幸运转盘', wishes:'许愿池', archive:'存档与统计', settings:'工作台设置', student:'学生中心'};
let currentView = 'overview';
let mode = 'student';
let currentStudentId = '';

function render(){
  if(mode === 'student' && ['overview','quick','score','groups','ranks','wheel','archive','settings'].indexOf(currentView) >= 0) currentView = 'student';
  if(mode === 'teacher' && !views[currentView]) currentView = 'overview';
  $('#viewRoot').innerHTML = (views[currentView] || renderOverview)();
  $('#viewTitle').textContent = NAV_LABEL[currentView] || '首页概览';
  const r = activeRound();
  $('#roundLabel').textContent = r ? r.name + ' · 进行中' : '未开启轮次';
  $('#brandSub').textContent = settings() ? settings().className : '积分工作台';
  document.querySelectorAll('.nav-item').forEach(n => {
    n.classList.toggle('active', n.dataset.view === currentView);
    const m = n.dataset.mode;
    n.classList.toggle('hidden', mode === 'student' ? m === 'teacher' : !views[n.dataset.view]);
  });
  const pill = $('#modePill');
  pill.className = 'mode-pill' + (mode === 'student' ? ' student' : '');
  pill.innerHTML = svg(mode === 'student' ? I.eye : I.lock) + '<span>' + (mode === 'student' ? '学生查看端' : '班主任模式') + '</span>';
  $$('.tb-tools').forEach(b => b.classList.toggle('hidden', mode === 'student'));
  syncQDock();
  if(currentView === 'quick'){ const s = $('#qSearch'); if(s) s.value = qk.kw; applyQFilter(); }
}
function switchView(v){
  currentView = v;
  $('#sidebar').classList.remove('open');
  const sc = $('#scrim'); if(sc) sc.classList.remove('show');
  render();
}

/* ═══════════════ 拍照识别：手写名单 → 自动填分 ═══════════════
   设计取舍（重要）：
   1) 全部在本机完成，照片不联网上传，学生名单与笔迹不出这台电脑；
   2) 手写体识别率有限，所以绝不「直接写分」——一律先识别出「姓名 + 分值」的明细表，
      由老师核对/改错后再写入，写入后还能一键撤回；
   3) 姓名不认识时，用「同姓 + 字形相近 + 小组」三级模糊匹配，把候选摆出来让老师点选，
      比强行猜一个错名字安全得多。 */
let shot = null;            // {dataUrl, text, items, busy, note, focusId}
const SHOT_NAMES = [];      // 占位，避免与后续常量冲突

/* 把姓名按字拆开，便于做字形相似度比较 */
function nameGrams(s){
  const a = String(s || '').replace(/[\s·．.、,，]/g, '');
  const out = [];
  for(let i = 0; i < a.length; i++) out.push(a[i]);
  return out;
}
/* 字符外形相似度：完全一致 1；偏旁/结构相近给分；否则 0 */
function charSim(a, b){
  if(a === b) return 1;
  if(!a || !b) return 0;
  const RAD = ['氵','冫','扌','讠','忄','亻','纟','木','火','土','钅','礻','衤','月','日','目','艹','竹','宀','辶','阝','攵','刂','囗','口','女','子','马','鸟','鱼','虫','王','石','禾','米','田','力','又','大','小','广','厂','尸','户','门','心','手','足','走','车','舟','页','风','雨','隹'];
  const bad = (x, y) => RAD.indexOf(x) >= 0 && RAD.indexOf(y) >= 0 && RAD.indexOf(x) !== RAD.indexOf(y);
  if(bad(a, b)) return 0;
  /* 同一部首 / 常见形近字，给 0.45 的相似度，作为候选提示 */
  if(RAD.indexOf(a) >= 0 && RAD.indexOf(b) >= 0) return 0.45;
  const HOMO = [['的','得'],['已','己','巳'],['未','末'],['戌','戍'],['日','曰'],['王','玉'],['天','夭'],['干','千'],['土','士'],['人','入'],['力','刀'],['贝','见'],['雨','两'],['门','冂'],['白','自'],['木','本'],['大','太'],['小','少'],['口','囗'],['石','右'],['田','由'],['甲','申'],['车','东'],['马','冯'],['风','凤'],['鸟','乌'],['鱼','角'],['页','顶'],['隹','隹']];
  for(const pair of HOMO){ if((pair[0]===a && pair[1]===b) || (pair[1]===a && pair[0]===b)) return 0.6; }
  return 0;
}
/* 姓名匹配：先精确，再同姓+字数，再字形相似，最后给出候选 */
function matchStudent(name){
  const nm = String(name || '').replace(/[\s·．.、,，0-9]/g, '');
  if(!nm) return {level:'none', cands:[]};
  const exact = data.students.filter(s => s.name === nm);
  if(exact.length) return {level:'exact', sid:exact[0].sid, name:exact[0].name, cands:[]};
  const bySurname = data.students.filter(s => s.name[0] === nm[0]);
  const sameLen = bySurname.filter(s => s.name.length === nm.length);
  if(sameLen.length === 1) return {level:'surname', sid:sameLen[0].sid, name:sameLen[0].name, cands:[]};
  const pool = (sameLen.length ? sameLen : bySurname.length ? bySurname : data.students);
  const scored = pool.map(s => {
    const A = nameGrams(nm), B = nameGrams(s.name);
    const n = Math.max(A.length, B.length);
    let sc = 0;
    for(let i = 0; i < n; i++) sc += charSim(A[i] || '', B[i] || '');
    return {sid:s.sid, name:s.name, score: n ? sc / n : 0};
  }).filter(x => x.score >= 0.42).sort((a, b) => b.score - a.score).slice(0, 4);
  if(scored.length === 1 && scored[0].score >= 0.75) return {level:'fuzzy', sid:scored[0].sid, name:scored[0].name, cands:scored};
  if(scored.length) return {level:'cands', cands:scored};
  return {level:'none', cands:[]};
}
/* 小组 / 独立小队匹配：照片和表格里经常直接写「第2组」「第3组」整组加分 */
const CN_NUM = {一:1, 二:2, 三:3, 四:4, 五:5, 六:6, 七:7, 八:8, 九:9, 十:10, 零:0, 两:2};
/* 把「第2组 / 2组 / 第二组 / 第 2 小组 / 第2队」统一成数字序号，便于跨写法比对 */
function groupOrdinal(name){
  const nm = String(name || '').replace(/[\s·．.、,，]/g, '').replace(/[（(].*?[)）]/g, '');
  const m = nm.match(/^第?([0-9一二三四五六七八九十两零]{1,2})(?:组|小组|队|小队)$/);
  if(!m) return null;
  const raw = m[1];
  if(/^[0-9]+$/.test(raw)) return parseInt(raw, 10);
  let v = 0, seen = false;
  for(const ch of raw){ if(CN_NUM[ch] == null) return null; v = v * 10 + CN_NUM[ch]; seen = true; }
  return seen ? v : null;
}
function matchGroup(name){
  const nm = String(name || '').replace(/[\s·．.、,，0-9]/g, '');
  if(!nm) return null;
  const live = data.groups.filter(g => !g.archived);
  const strip = s => String(s).replace(' · 独立小队', '');
  const norm = s => strip(s).replace(/[（(].*?[)）]/g, '').replace(/\s/g, '');
  let g = live.filter(x => x.name === nm)[0];
  if(g) return g;
  g = live.filter(x => strip(x.name) === nm)[0];
  if(g) return g;
  g = live.filter(x => norm(x.name) === nm)[0];
  if(g) return g;
  /* 「第2组」「2组」「第二组」「第 2 小组」等口语写法：统一成序号比对 */
  const want = groupOrdinal(name);
  if(want != null && want > 0){
    const hit = live.filter(x => groupOrdinal(x.name) === want)[0];
    if(hit) return hit;
  }
  /* 独立小队常被直接写学生名 */
  const solo = live.filter(x => x.type === 'solo' && strip(x.name) === nm)[0];
  if(solo) return solo;
  return null;
}
/* 一个人名既可能是学生也可能是小组名：优先学生，其次小组 */
function matchTarget(name){
  const s = matchStudent(name);
  if(s.level !== 'none' && s.level !== 'cands') return {target:'student', sid:s.sid, name:s.name, level:s.level, cands:[]};
  const g = matchGroup(name);
  if(g) return {target:'group', gid:g.id, name:g.name, level:'group', cands:[]};
  return {target:'student', level:'none', cands:s.cands || []};
}
/* 图片预处理：等比缩放 → 灰度 → 对比度拉伸，产出一张便于人工核对的清晰图 */
function shotPrep(dataUrl, cb){
  const img = new Image();
  img.onload = () => {
    const cap = 1600;
    const sc = Math.min(1, cap / Math.max(img.width, img.height));
    const w = Math.max(1, Math.round(img.width * sc)), h = Math.max(1, Math.round(img.height * sc));
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const g = c.getContext('2d');
    g.drawImage(img, 0, 0, w, h);
    try{
      const d = g.getImageData(0, 0, w, h), p = d.data;
      let lo = 255, hi = 0;
      for(let i = 0; i < p.length; i += 4){
        const v = (p[i] * 0.299 + p[i+1] * 0.587 + p[i+2] * 0.114) | 0;
        if(v < lo) lo = v; if(v > hi) hi = v;
      }
      const span = Math.max(1, hi - lo);
      for(let i = 0; i < p.length; i += 4){
        let v = (p[i] * 0.299 + p[i+1] * 0.587 + p[i+2] * 0.114) | 0;
        v = Math.max(0, Math.min(255, Math.round((v - lo) * 255 / span)));
        v = Math.max(0, Math.min(255, Math.round((v - 128) * 1.28 + 128)));
        p[i] = p[i+1] = p[i+2] = v; p[i+3] = 255;
      }
      g.putImageData(d, 0, 0);
    }catch(e){ /* 跨域或画布受限时退回原图，不阻断流程 */ }
    cb(c.toDataURL('image/jpeg', 0.86));
  };
  img.onerror = () => cb(dataUrl);
  img.src = dataUrl;
}
function nowStamp(){
  const d = new Date();
  return p2(d.getMonth() + 1) + '-' + p2(d.getDate()) + ' ' + p2(d.getHours()) + ':' + p2(d.getMinutes());
}
/* 从识别文本里抽出「姓名 + 分值」明细 */
function shotItemsFromText(text){
  const items = parseScoreItems(text, shot && shot.amount ? shot.amount : 2);
  const tm = String(text || '').match(/(?:事由|原因|说明|理由)\s*[:：]\s*([^\n]+)/);
  const common = tm ? tm[1].trim() : '';
  items.forEach(it => {
    if(!it.reason && common) it.reason = common;
    const m = matchTarget(it.name);
    it.raw = it.name;
    if(m.target === 'student' && (m.level === 'exact' || m.level === 'surname' || m.level === 'fuzzy')){
      it.target = 'student'; it.id = m.sid; it.name = m.name; it.ok = true; it.hit = m.level; it.cands = [];
    }else if(m.target === 'group'){
      it.target = 'group'; it.id = m.gid; it.name = m.name; it.ok = true; it.hit = 'group'; it.cands = [];
    }else{
      it.target = 'student'; it.id = ''; it.ok = false; it.hit = 'none'; it.cands = m.cands || [];
    }
  });
  return items;
}
function shotAppendRow(){
  if(!shot) return;
  shot.items.push({target:'student', id:'', name:'', raw:'', delta:r1(shot.amount || 2), reason:'', ok:false, hit:'none', cands:[], manual:true});
  renderShotModal();
  setTimeout(() => {
    const rows = $$('#shotBody tr');
    const last = rows[rows.length - 1];
    if(last){ const inp = last.querySelector('input[data-f="name"]'); if(inp) inp.focus(); }
  }, 30);
}
function renderShotModal(extraHTML){
  if(!shot) return;
  const busy = shot.busy;
  const onText = shot.tab === 'text' || !!shot.text;
  const tabs = '<div class="qmode"><button class="' + (!onText ? 'on' : '') + '" data-act="shotTab" data-v="photo">① 拍照片</button>' +
    '<button class="' + (onText ? 'on' : '') + '" data-act="shotTab" data-v="text">② 粘贴文字 / 手动录入</button></div>';
  const head = tabs +
    '<div class="notice" style="margin-top:16px">' + svg(I.camera) + '<div>' +
      '<b>怎么用最快：</b>拍下计分表 → 用手机相册或微信「<b>提取文字</b>」把表格变成文字 → 粘贴到第 ② 步。' +
      '本工作台负责帮你<b>认名字、认分数、匹配学生</b>，识别这一步交给系统自带的工具，比在网页里硬认准得多。<br>' +
      '<span class="muted" style="font-size:13.5px">本工作台是离线单文件，浏览器里没有手写 OCR 引擎，' +
      '所以不会假装能认出手写字——而是让你用最快的方式把字变成文本，剩下的交给我。分值支持 1 位小数。</span></div></div>';

  const preview = '<div class="shot-wrap" style="margin-top:16px">' +
    '<div class="shot-preview">' + (shot.dataUrl
      ? '<img src="' + shot.dataUrl + '" alt="计分表照片">'
      : '<div class="ph">' + svg(I.camera) + '还没有照片<br><span style="font-size:13.5px">拍一张或选择一张计分表照片</span></div>') + '</div>' +
    '<div class="shot-side">' +
      '<input type="file" id="shotCam" accept="image/*" capture="environment" class="hidden">' +
      '<input type="file" id="shotFile" accept="image/*" class="hidden">' +
      '<button class="shot-btn primary" data-act="shotCamera">' + svg(I.camera) + '拍照 / 选图</button>' +
      '<button class="shot-btn gold" data-act="shotGotoText">' + svg(I.edit) + '去粘贴文字 →</button>' +
      (shot.text ? '<button class="shot-btn ghost" data-act="shotClear">' + svg(I.trash) + '清空重来</button>' : '') +
      '<div class="shot-tip"><b>拍照要点（为提取文字做准备）</b><br>' +
      '· 拍正、别歪、别反光、光线足<br>· 一行一个人，姓名和数字分成两列<br>' +
      '· 字写大一点，别连笔太多<br>· 拍完直接用相册/微信「提取文字」</div>' +
    '</div></div>' +
    '<div class="shot-steps">' +
      '<div class="shot-step"><div class="n">1</div><div class="t">拍下计分表</div><div class="d">手机上直接拍</div></div>' +
      '<div class="shot-step"><div class="n">2</div><div class="t">提取文字</div><div class="d">相册长按 / 微信扫一扫</div></div>' +
      '<div class="shot-step"><div class="n">3</div><div class="t">粘到这里</div><div class="d">自动匹配学生</div></div>' +
      '<div class="shot-step"><div class="n">4</div><div class="t">核对写入</div><div class="d">可撤回，永久留档</div></div>' +
    '</div>';

  const dims = QK_DIMS.map(d => '<button class="qbtn sm' + (shot.dims[d[0]] ? ' on dim-' + d[0] : '') + '" data-act="shotDim" data-k="' + d[0] + '">' +
    (shot.dims[d[0]] ? svg(I.check) : '') + d[1] + '</button>').join('');
  const opts = '<div class="card" style="margin-top:18px;box-shadow:none"><div class="qrow"><span class="qlabel">写入体系</span>' +
    '<div style="display:flex;gap:10px;flex-wrap:wrap">' + dims + '</div>' +
    '<span class="muted" style="font-size:13.5px">可多选，三套互相独立</span></div>' +
    '<div class="qrow"><span class="qlabel">默认分值</span>' +
      '<input id="shotAmt" type="number" min="0.1" step="0.1" max="999" value="' + fmtPts(shot.amount || 2) + '" style="width:110px;height:50px;' +
      'border:1px solid var(--line);border-radius:14px;font-size:19px;font-weight:900;text-align:center;font-family:inherit">' +
      '<span class="muted" style="font-size:13.5px">照片里没写数字时用这个分值，支持 1 位小数</span></div></div>';

  let body = '';
  if(shot.text){
    const its = shot.items || [];
    const okN = its.filter(i => i.ok).length;
    const rows = its.map((it, i) => {
      const cands = (!it.ok && it.cands && it.cands.length)
        ? '<div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:6px">' + it.cands.map(c =>
            '<button class="btn btn-sm" data-act="shotUseCand" data-i="' + i + '" data-sid="' + c.sid + '">' +
            esc(c.name) + ' ·' + Math.round(c.score * 100) + '%</button>').join('') + '</div>'
        : '';
      const hitTag = it.ok
        ? (it.hit === 'exact' ? '<span class="tag t-green">精确匹配</span>'
           : it.hit === 'surname' ? '<span class="tag t-blue">同姓匹配</span>'
           : '<span class="tag t-amber">字形相近</span>')
        : (cands ? '<span class="tag t-gray">需确认</span>' : '<span class="tag t-gray">未找到</span>');
      return '<tr><td>' + (i + 1) + '</td>' +
        '<td><input data-f="name" data-i="' + i + '" value="' + esc(it.name || it.raw || '') + '" placeholder="姓名" ' +
          'style="width:100%;min-width:110px;height:44px;border:1px solid var(--line);border-radius:12px;padding:0 12px;font-size:16px;font-weight:700;font-family:inherit;color:var(--ink)"></td>' +
        '<td><input data-f="delta" data-i="' + i + '" type="number" step="0.1" value="' + (it.delta == null ? '' : fmtPts(it.delta)) + '" ' +
          'style="width:88px;height:44px;border:1px solid var(--line);border-radius:12px;text-align:center;font-size:17px;font-weight:900;font-family:inherit;color:var(--ink)"></td>' +
        '<td><input data-f="reason" data-i="' + i + '" value="' + esc(it.reason || '') + '" placeholder="事由（可留空）" ' +
          'style="width:100%;min-width:130px;height:44px;border:1px solid var(--line);border-radius:12px;padding:0 12px;font-size:15px;font-family:inherit;color:var(--ink)"></td>' +
        '<td>' + hitTag + cands + '</td></tr>';
    }).join('');
    body = '<div class="card" style="margin-top:18px"><div class="card-head"><div>' +
      '<h3 class="card-title">' + svg(I.check) + '识别结果（共 ' + its.length + ' 行，已匹配 ' + okN + ' 行）</h3>' +
      '<p class="card-sub">直接在表格里改姓名的错字或分值；认不准的可以点右侧候选按钮。修改会即时生效。</p></div>' +
      '<button class="btn btn-sm" data-act="shotAddRow">' + svg(I.plus) + '补一行</button></div>' +
      '<div class="tbl-preview" style="max-height:360px">' +
      (its.length
        ? '<table class="table" id="shotTable"><thead><tr><th style="width:46px">#</th><th>姓名（可改）</th><th style="width:100px">分值</th><th>事由</th><th style="width:210px">匹配状态</th></tr></thead><tbody id="shotBody">' + rows + '</tbody></table>'
        : '<div class="impact">没有从这张照片里读出条目。可以换张更清晰的照片，或点下面的「手动录入 / 粘贴」自己填写。</div>') +
      '</div>' +
      (its.length ? '<div style="margin-top:14px;display:flex;gap:12px;flex-wrap:wrap">' +
        '<button class="btn btn-sm" data-act="shotDropBad">' + svg(I.trash) + '删掉没匹配上的行</button>' +
        '<button class="btn btn-sm" data-act="shotAsText">' + svg(I.edit) + '转成手动文本继续改</button></div>' : '') +
      '</div>' + opts;
  }else{
    body = '<div class="notice" style="margin-top:18px">' + svg(I.edit) + '<div>' +
      '<b>把提取出来的文字直接粘进下面的框</b>，点「识别名字和分数」，系统会自动把每行的姓名匹配到班上学生、把数字当作分值。' +
      '认不准的会给你候选按钮点选，全部核对过再写入。分值支持 1 位小数。</div></div>' +
      '<div class="field" style="margin-top:16px"><label>粘贴区域 · 每行一条（姓名 分值 ／ 姓名,分值 ／ 姓名 分值 事由）</label>' +
      '<textarea id="shotText" style="min-height:220px" placeholder="钟佳雯 5&#10;杨凯迪 3.5&#10;薛媛 4&#10;（直接从微信/相册提取的文字整段粘进来也行，多余的符号会自动忽略）"></textarea></div>' +
      '<div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:14px">' +
        '<button class="btn btn-primary" data-act="shotParse">' + svg(I.search) + '识别名字和分数</button>' +
        '<button class="btn" data-act="shotLoadMyRoster">' + svg(I.users) + '载入全班空表格（对着照片一行行填）</button>' +
      '</div>' + opts;
  }

  openModal('从计分表照片录入积分', head + preview + body +
    '<div class="modal-foot">' +
      '<button class="btn" data-act="closeModal">取消</button>' +
      (shot.text ? '<button class="btn" data-act="shotParse">' + svg(I.search) + '重新识别</button>' : '') +
      (shot.text ? '<button class="btn btn-primary" data-act="shotCommit">' + svg(I.check) + '核对无误，写入积分</button>' : '') +
    '</div>' + (extraHTML || ''), 'lg');
}
function openShotModal(){
  if(READONLY){ shot = null; toast('这是一份只读离线副本，不能修改数据', 'warn'); return; }
  shot = {dataUrl:'', text:'', items:null, busy:false, note:'',
    dims:{honor:true, personal:true}, amount:qk.amount || 2, sign:1};
  renderShotModal();
}
function shotPickFile(useCamera){
  const el = document.getElementById(useCamera ? 'shotCam' : 'shotFile');
  if(el) el.click();
}
function shotOnFile(f){
  if(!f) return;
  const fr = new FileReader();
  fr.onload = () => {
    shotPrep(fr.result, clear => {
      shot.dataUrl = clear; shot.text = ''; shot.items = null;
      renderShotModal();
      toast('照片已就位。现在用相册/微信「提取文字」，再把文字粘到第 ② 步', 'gold');
    });
  };
  fr.readAsDataURL(f);
}
/* 兼容旧入口：不再假装能认手写字，而是明确引导到「提取文字 → 粘贴」这条路 */
function shotRun(){
  if(!shot) return;
  if(!shot.dataUrl){ toast('请先拍一张或选一张计分表照片', 'warn'); return; }
  shot.tab = 'text';
  renderShotModal();
  toast('照片就绪。用相册/微信「提取文字」后，把文字粘到下面的框里，我来认名字和分数', 'gold', 5200);
  setTimeout(() => { const t = document.getElementById('shotText'); if(t) t.focus(); }, 140);
}
/* 图像→文本。
   说明：本工作台是「离线单文件、零外链」，浏览器里没有可用的手写 OCR 引擎，
   所以这里不会假装能认出手写字。真正的做法是把「识别」这一步交给系统自带的工具：
     ① 手机相册长按 → 「提取文字」（iOS / 安卓相册、微信「扫一扫→文字」都能做）
     ② 电脑上：Windows 截图工具 Win+Shift+S 框选 → 用微信/QQ 的「提取文字」
   拿到文字后贴进下面的框，本工作台负责「认名字 + 认分数 + 匹配学生」这件它擅长的事。
   若浏览器恰好提供了 TextDetector（实验特性），也一并利用。 */
function shotReadText(dataUrl){
  const hint = (shot && shot.hint) ? shot.hint : '';
  try{
    if(window.TextDetector && typeof window.TextDetector === 'function') return hint || '';
  }catch(e){}
  return hint || '';
}
/* 由老师粘贴的文本直接解析（拍照后主力路径） */
function shotUseText(t, amount){
  shot.text = t;
  if(amount) shot.amount = amount;
  shot.items = shotItemsFromText(t);
  renderShotModal();
}

/* 把「姓名 分值」文本一键转成可编辑网格，一行一人，方便对着照片填 */
function shotTextToGrid(){
  if(!shot) return;
  const rows = parseGrid(shot.text || '');
  if(!rows.length){ toast('先在上面的框里贴上文字（每行一个「姓名 分值」）', 'warn'); return; }
  shot.items = rows.map(r => {
    const nm = String(r[0] == null ? '' : r[0]).trim();
    if(!nm) return null;
    const sv = r[1] == null ? '' : String(r[1]).trim();
    let d = parsePts(sv);
    if(!isFinite(d) || isNaN(d) || !d) d = r1(shot.amount || 2);
    const reason = r[2] == null ? '' : String(r[2]).trim();
    const m = matchTarget(nm);
    const it = {raw:nm, name:nm, delta:d, reason:reason, ok:false, cands:[]};
    if(m.target === 'student' && (m.level === 'exact' || m.level === 'surname' || m.level === 'fuzzy')){
      it.target = 'student'; it.id = m.sid; it.name = m.name; it.ok = true; it.hit = m.level; it.cands = [];
    }else if(m.target === 'group'){
      it.target = 'group'; it.id = m.gid; it.name = m.name; it.ok = true; it.hit = 'group'; it.cands = [];
    }else{
      it.target = 'student'; it.id = ''; it.ok = false; it.hit = 'none'; it.cands = m.cands || [];
    }
    return it;
  }).filter(Boolean);
  if(!shot.items.length){ toast('没解析出有效行，检查一下格式', 'warn'); return; }
  shot.note = '已生成 ' + shot.items.length + ' 行，请核对姓名与分值后再写入。';
  renderShotModal();
}
function shotCommit(){
  if(!shot || !shot.items || !shot.items.length){ toast('请先识别或解析出条目', 'warn'); return; }
  const dims = Object.keys(shot.dims).filter(k => shot.dims[k]);
  if(!dims.length){ toast('请至少选择一套积分体系', 'warn'); return; }
  const okItems = shot.items.filter(i => i.ok && i.id);
  if(!okItems.length){ toast('还没有匹配到任何学生，请先核对姓名或点候选按钮', 'warn'); return; }
  const badN = shot.items.length - okItems.length;
  const rid = activeRound() ? activeRound().id : '';
  const ts = Date.now(), batch = uid();
  const deltas = okItems.map(i => i.delta);
  const mixed = deltas.some(d => d !== deltas[0]);
  const sids = [];
  let n = 0;
  okItems.forEach(it => {
    dims.forEach(dim => {
      const mk = o => { const r = Object.assign({id:uid(), ts:ts, kind:'score', dim:dim, delta:r1(it.delta),
        reason:it.reason || '拍照识别加分', batch:batch, operator:'teacher', src:'photo'}, o);
        r.roundId = (r.dim === 'personal' || r.dim === 'cycle') ? rid : '';
        data.records.push(r); queuePut('records', r); n += 1; };
      if(it.target === 'group'){
        const g = grp(it.id); if(!g) return;
        members(g.id).forEach(m => mk({sid:m.sid, gid:g.id}));
      }else{
        const s = stud(it.id); if(!s) return;
        mk({sid:s.sid, gid:s.groupId || null});
        if(sids.indexOf(s.sid) < 0) sids.push(s.sid);
      }
    });
  });
  if(!n){ toast('没有写入任何记录', 'warn'); return; }
  markQkLast({batch:batch, ts:ts, delta:mixed ? null : r1(deltas[0]), dims:dims, reason:'拍照识别加分', n:n},
    '拍照识别 ' + okItems.length + ' 条');
  closeModal();
  shot = null;
  if(currentView !== 'quick') switchView('quick'); else render();
  setTimeout(() => sids.forEach(sid => refreshQCard(sid)), 30);
  toast('已写入 ' + n + ' 条积分记录（' + okItems.length + ' 人）' +
    (badN ? '，跳过 ' + badN + ' 行未匹配的' : '') + '；可点「撤回这一次」反悔', 'gold');
}

/* ═══════════════ 下载 / CSV ═══════════════ */
function download(name, text, mime){
  const blob = new Blob(['\ufeff' + text], {type: mime});
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click(); document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(a.href), 3000);
}
function csvDownload(filename, headers, rows){
  const es = v => { const s = (v == null ? '' : String(v)); return /[",\n]/.test(s) ? '"' + s.replace(/"/g,'""') + '"' : s; };
  const lines = [headers.map(es).join(',')].concat(rows.map(r => r.map(es).join(',')));
  download(filename, lines.join('\r\n'), 'text/csv;charset=utf-8');
}
function readImage(file, cb, max){
  const cap = max || 420;
  const fr = new FileReader();
  fr.onload = () => {
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(1, cap / Math.max(img.width, img.height));
      const w = Math.max(1, Math.round(img.width * scale)), h = Math.max(1, Math.round(img.height * scale));
      const c = document.createElement('canvas'); c.width = w; c.height = h;
      c.getContext('2d').drawImage(img, 0, 0, w, h);
      cb(c.toDataURL('image/jpeg', 0.82));
    };
    img.src = fr.result;
  };
  fr.readAsDataURL(file);
}

/* ═══════════════ 加减分弹窗（核心）═══════════════ */
let sc = null, modalBadge = BADGE_KEYS[0], itemImg = '';
const fmtD = v => { const n = r1(v); return (n > 0 ? '+' : '') + fmtPts(n); };
const svgS = (p, size, style) => '<svg viewBox="0 0 24 24" width="' + size + '" height="' + size + '" style="' + (style || '') + '">' + p + '</svg>';

function openScoreModal(tt, tid, sign){
  sc = {tt:tt, tid:tid, sign:sign || 1, dims:{personal:true, honor:true}, amount:1, reason:''};
  renderScoreModal();
}
function scoreTargetOptions(){
  const stuOpts = '<optgroup label="学生">' + data.students.map(s =>
    '<option value="student:' + s.sid + '"' + (sc.tt === 'student' && sc.tid === s.sid ? ' selected' : '') + '>' +
    esc(s.name) + '（' + esc(groupName(s.sid)) + '）</option>').join('') + '</optgroup>';
  const teamOpts = '<optgroup label="多人小组">' + data.groups.filter(g => g.type === 'team' && !g.archived).map(g =>
    '<option value="group:' + g.id + '"' + (sc.tt === 'group' && sc.tid === g.id ? ' selected' : '') + '>' + esc(g.name) + '</option>').join('') + '</optgroup>';
  const soloOpts = '<optgroup label="独立小队">' + data.groups.filter(g => g.type === 'solo' && !g.archived).map(g =>
    '<option value="group:' + g.id + '"' + (sc.tt === 'group' && sc.tid === g.id ? ' selected' : '') + '>' + esc(g.name) + '</option>').join('') + '</optgroup>';
  return stuOpts + teamOpts + soloOpts;
}
function impactHTML(){
  const dims = Object.keys(sc.dims).filter(k => sc.dims[k]);
  const v = fmtD(r1(sc.sign * sc.amount));
  if(!dims.length) return '请至少选择一套积分体系，否则不会写入任何记录。';
  const tName = sc.tt === 'student' ? (stud(sc.tid) || {}).name : (grp(sc.tid) || {}).name;
  const n = sc.tt === 'group' ? members(sc.tid).length : 1;
  return dims.map(d => {
    if(d === 'honor') return '金币 <b>' + v + '</b> → ' + (sc.tt === 'group'
      ? '该组 ' + n + ' 名成员每人各 ' + v + '（永不清零，可用于兑换礼物）'
      : esc(tName) + '（永不清零，可用于兑换礼物）');
    return '个人分（本轮）<b>' + v + '</b> → ' + (sc.tt === 'group'
      ? '该组 ' + n + ' 名成员每人各 ' + v + '；小组分随之变化'
      : esc(tName) + '；其所在小组「' + esc(groupName(sc.tid)) + '」的小组分随之变化');
  }).join('<br>');
}
function renderScoreModal(){
  const st = settings();
  const isStu = sc.tt === 'student';
  const target = isStu ? stud(sc.tid) : grp(sc.tid);
  if(!target){ closeModal(); return; }
  const reasons = sc.sign > 0 ? st.plusReasons : st.minusReasons;
  const dimBtns = [['personal','个人分（本轮）'],['honor','金币（永久）']].map(d =>
    '<button class="btn btn-sm ' + (sc.dims[d[0]] ? 'btn-primary' : '') + '" data-act="dim" data-k="' + d[0] + '">' +
    (sc.dims[d[0]] ? svg(I.check) : '') + d[1] + '</button>').join('');
  const amounts = [1,2,3,5,10].map(a => '<button class="amount-btn ' + (sc.amount === a ? 'on' : '') + '" data-act="amount" data-v="' + a + '">' + a + '</button>').join('');
  const rBtns = reasons.map(r => '<button class="reason-btn ' + (sc.sign < 0 ? 'minus ' : '') + (sc.reason === r ? 'on' : '') + '" data-act="reason" data-v="' + esc(r) + '">' + esc(r) + '</button>').join('');
  openModal((sc.sign > 0 ? '加分' : '减分') + ' · ' + esc(target.name),
    '<div class="field" style="margin-bottom:20px"><label>加减分对象（学生 / 多人小组 / 独立小队）</label>' +
      '<select data-act="scoreTarget">' + scoreTargetOptions() + '</select></div>' +
    '<div class="field" style="margin-bottom:18px"><label>方向</label><div class="sign-seg">' +
      '<button class="sign-btn plus ' + (sc.sign > 0 ? 'on' : '') + '" data-act="sign" data-v="1">加分</button>' +
      '<button class="sign-btn minus ' + (sc.sign < 0 ? 'on' : '') + '" data-act="sign" data-v="-1">减分</button></div></div>' +
    '<div class="field" style="margin-bottom:18px"><label>写入哪几套积分（可多选，两套互相独立）</label>' +
      '<div style="display:flex;gap:10px;flex-wrap:wrap">' + dimBtns + '</div>' +
      '<p class="muted" style="font-size:13.5px;margin:8px 0 0">个人分每个周期从零开始；金币永不清零，用于兑换礼物。' +
      '<b>给小组记分＝给组内每人各记一份</b>，小组总分由组内个人分自动加总。分值支持 1 位小数。</p></div>' +
    '<div class="field" style="margin-bottom:18px"><label>分值</label><div style="display:flex;gap:12px;align-items:center;flex-wrap:wrap">' +
      '<div class="amount-grid">' + amounts + '</div>' +
      '<input id="scAmount" type="number" min="0.1" step="0.1" max="999" value="' + fmtPts(sc.amount) + '" style="width:110px;height:52px;border:1px solid var(--line);border-radius:14px;font-size:20px;font-weight:800;text-align:center;font-family:inherit;color:var(--ink)">' +
      '<span class="muted">分</span></div></div>' +
    '<div class="field" style="margin-bottom:18px"><label>' + (sc.sign > 0 ? '加分理由' : '减分理由') + '（点选一个）</label>' +
      '<div class="reason-grid">' + rBtns + '</div>' +
      '<input id="scReason" placeholder="特殊情况可在此自定义填写" value="' + esc(sc.reason) + '" style="margin-top:12px;height:48px;border:1px solid var(--line);border-radius:12px;padding:0 14px;font-size:15.5px;font-family:inherit"></div>' +
    '<div class="impact"><b>本次将写入：</b><br>' + impactHTML() + '</div>' +
    '<div class="modal-foot"><button class="btn" data-act="closeModal">取消</button>' +
      '<button class="btn btn-primary btn-lg" data-act="doScore">' + (sc.sign > 0 ? '确认加分' : '确认减分') + '</button></div>');
}
function applyScore(){
  if(!sc) return;
  if(READONLY){ toast('这是一份只读离线副本，不能修改数据', 'warn'); return; }
  const dims = Object.keys(sc.dims).filter(k => sc.dims[k]);
  if(!dims.length){ toast('请至少选择一套积分体系', 'warn'); return; }
  if(!(sc.amount > 0)){ toast('分值需要大于 0', 'warn'); return; }
  const reason = (sc.reason || '').trim() || (sc.sign > 0 ? '表现优秀' : '需要改进');
  const rid = activeRound() ? activeRound().id : '';
  const delta = r1(sc.sign * sc.amount);
  const ts = Date.now(), batch = uid();
  const push = rec => { rec.roundId = (rec.dim === 'personal' || rec.dim === 'cycle') ? rid : '';
    data.records.push(rec); queuePut('records', rec); };
  let n = 0;
  /* 所有分数一律记在个人名义下；小组分由组内个人分自动加总 */
  if(sc.tt === 'student'){
    const s = stud(sc.tid);
    if(!s) return;
    dims.forEach(dim => push({id:uid(), ts:ts, kind:'score', dim:dim, delta:delta, reason:reason,
      sid:s.sid, gid:s.groupId || null, batch:batch, operator:'teacher'}));
    n = 1;
  }else{
    const g = grp(sc.tid);
    if(!g) return;
    const ms = members(g.id);
    dims.forEach(dim => {
      ms.forEach(m => push({id:uid(), ts:ts, kind:'score', dim:dim, delta:delta, reason:reason,
        sid:m.sid, gid:g.id, batch:batch, operator:'teacher'}));
    });
    n = ms.length;
  }
  const tName = sc.tt === 'student' ? (stud(sc.tid) || {}).name : (grp(sc.tid) || {}).name;
  toast((delta > 0 ? '已加分 ' : '已减分 ') + fmtPts(Math.abs(delta)) + ' 分 · ' + tName + (sc.tt === 'group' ? '（' + n + ' 名学生各计）' : ''), delta > 0 ? '' : 'warn');
  closeModal(); sc = null; render();
}

/* ═══════════════ 学生明细 ═══════════════ */
function studentDetail(sid){
  const s = stud(sid); if(!s) return;
  const recs = data.records.filter(r => r.sid === sid).sort((a,b) => b.ts - a.ts).slice(0, 40);
  const rows = recs.length ? recs.map(r => '<tr><td>' + fmtTime(r.ts) + '</td><td><span class="tag ' + dimTag(r.dim) + '">' + dimName(r.dim) + '</span></td>' +
    '<td>' + esc(r.reason) + '</td><td class="num" style="font-weight:800;color:' + (r.delta >= 0 ? 'var(--success)' : 'var(--danger)') + '">' + fmtD(r.delta) + '</td></tr>').join('')
    : '<tr><td colspan="4" class="muted">还没有记录</td></tr>';
  openModal(esc(s.name) + ' · 积分明细',
    '<div class="grid g3" style="margin-bottom:20px">' +
      '<div class="sc personal"><div class="k">个人分（本轮）</div><div class="v">' + fmtPts(personalOf(sid)) + '</div></div>' +
      '<div class="sc honor"><div class="k">金币（背包）</div><div class="v">' + fmtPts(honorOf(sid)) + '</div></div>' +
      '<div class="sc personal"><div class="k">个人分(本轮)</div><div class="v">' + fmtPts(personalOf(sid)) + '</div></div>' +
    '</div>' +
    '<div class="table-wrap"><table class="table"><thead><tr><th>时间</th><th>积分体系</th><th>事由</th><th class="num">分值</th></tr></thead><tbody>' + rows + '</tbody></table></div>' +
    '<div class="modal-foot">' +
      '<button class="btn" data-act="setScore" data-sid="' + sid + '">' + svg(I.keypad) + '手动设定分数</button>' +
      '<button class="btn" data-act="zeroStu" data-sid="' + sid + '" style="color:var(--danger)">' + svg(I.eraser) + '清零该生分数</button>' +
      '<button class="btn btn-primary" data-act="closeModal">关闭</button></div>', 'lg');
}

/* ═══════════════ 小组管理动作 ═══════════════ */
function newGroupModal(){
  modalBadge = BADGE_KEYS[0];
  openModal('新增小组',
    '<div class="field"><label>小组名称</label><input id="ngName" placeholder="例如：星轨组 / 第 7 组" style="height:48px;border:1px solid var(--line);border-radius:12px;padding:0 14px;font-size:15.5px;font-family:inherit"></div>' +
    '<div style="margin-top:20px"><b>选择徽章</b><div class="badge-pick" id="ngBadges" style="margin-top:12px">' +
      BADGE_KEYS.map(k => '<div class="badge-opt ' + (k === modalBadge ? 'on' : '') + '" data-act="badgeOpt" data-k="' + k + '">' + badgeSVG(k) + '</div>').join('') + '</div></div>' +
    '<div class="modal-foot"><button class="btn" data-act="closeModal">取消</button>' +
    '<button class="btn btn-primary" data-act="doNewGroup">创建小组</button></div>', 'sm');
}
function badgeModal(gid){
  const g = grp(gid); if(!g) return;
  openModal('更换「' + esc(g.name) + '」的徽章',
    '<div class="badge-pick">' + BADGE_KEYS.map(k =>
      '<div class="badge-opt ' + (k === g.badge ? 'on' : '') + '" data-act="setBadge" data-gid="' + gid + '" data-k="' + k + '">' + badgeSVG(k) + '</div>').join('') + '</div>' +
    '<div class="impact" style="margin-top:18px">徽章只影响显示，不影响积分与排名。</div>' +
    '<div class="modal-foot"><button class="btn" data-act="closeModal">关闭</button></div>', 'sm');
}
function moveMemberModal(sid){
  const s = stud(sid); if(!s) return;
  const opts = data.groups.filter(g => !g.archived && g.id !== s.groupId).map(g =>
    '<option value="' + g.id + '">' + esc(g.name) + '（' + typeName(g.type) + ' · ' + members(g.id).length + ' 人）</option>').join('');
  openModal('调整「' + esc(s.name) + '」的小组',
    '<div class="field"><label>调到哪个小组 / 小队</label><select data-act="doMove" data-sid="' + sid + '">' +
      '<option value="">（移出小组，暂不分组）</option>' + opts + '</select></div>' +
    '<div class="impact" style="margin-top:18px">学生的<b>个人分与金币始终跟随本人</b>，不会因调组变化；' +
    '个人分与金币都随学生本人一起转入新小组（记录永久留档）。独立小队只能有 1 名成员。</div>' +
    '<div class="modal-foot"><button class="btn" data-act="closeModal">取消</button></div>', 'sm');
}
function doMove(sid, gid){
  const s = stud(sid); if(!s) return;
  if(gid){
    const g = grp(gid); if(!g) return;
    if(g.type === 'solo' && members(gid).length >= 1){ toast('独立小队只能有 1 名成员，请选择多人小组', 'warn'); return; }
    s.groupId = gid; upsert('students', s, 'sid');
    toast(s.name + ' 已调入 ' + g.name + '，积分跟随学生迁移');
  }else{
    s.groupId = null; upsert('students', s, 'sid');
    toast(s.name + ' 已移出小组，暂未分组', 'warn');
  }
  closeModal(); render();
}
function autoGroupModal(){
  openModal('自动分组',
    '<div class="impact">当前有 <b>' + ungrouped().length + '</b> 名未分组学生。按每组人数自动新建小组并分配，多余的同学会留在未分组列表。</div>' +
    '<div class="field" style="margin-top:18px"><label>每组人数</label><input id="agSize" type="number" min="2" max="10" value="5" style="height:48px;border:1px solid var(--line);border-radius:12px;padding:0 14px;font-size:16px;font-family:inherit"></div>' +
    '<div class="modal-foot"><button class="btn" data-act="closeModal">取消</button>' +
    '<button class="btn btn-primary" data-act="doAutoGroup">开始分组</button></div>', 'sm');
}
function doAutoGroup(){
  const size = Math.max(2, parseInt(($('#agSize') || {}).value || '5', 10));
  const list = ungrouped().slice();
  if(!list.length){ toast('没有未分组学生', 'warn'); return; }
  let gi = data.groups.filter(g => g.type === 'team').length;
  let i = 0;
  while(i < list.length){
    const chunk = list.slice(i, i + size);
    gi += 1;
    const gid = 'G' + uid().slice(-5);
    const g = {id:gid, name:'第 ' + gi + ' 组', type:'team', badge:BADGE_KEYS[gi % BADGE_KEYS.length], createdAt:Date.now(), archived:false};
    data.groups.push(g); queuePut('groups', g);
    chunk.forEach(s => { s.groupId = gid; upsert('students', s, 'sid'); });
    i += size;
  }
  toast('已完成分组，共新建 ' + gi + ' 个小组');
  closeModal(); render();
}

/* ═══════════════ 商城动作 ═══════════════ */
let editingItemId = '';
function itemModal(id){
  editingItemId = id || '';
  const it = id ? data.shop.find(x => x.id === id) : null;
  itemImg = it ? (it.img || '') : '';
  openModal(it ? '编辑商品' : '新增商品',
    '<div class="form-grid">' +
      '<label class="field">商品名称<input id="itName" value="' + esc(it ? it.name : '') + '" placeholder="例如：拼豆材料包"></label>' +
      '<label class="field">所需金币<input id="itCost" type="number" min="0.1" step="0.1" value="' + (it ? fmtPts(it.cost) : 20) + '"></label>' +
      '<label class="field">库存（-1 表示不限量）<input id="itStock" type="number" min="-1" value="' + (it && it.stock != null ? it.stock : -1) + '"></label>' +
      '<label class="field">商品说明<input id="itDesc" value="' + esc(it ? (it.desc || '') : '') + '" placeholder="选填"></label>' +
    '</div>' +
    '<div style="margin-top:18px"><b>商品图片（选填）</b>' +
      '<div style="display:flex;align-items:center;gap:16px;margin-top:12px">' +
        '<div class="shop-img" id="itImgBox" style="width:140px;height:110px;border:1px solid var(--line);border-radius:14px">' +
          (itemImg ? '<img src="' + itemImg + '">' : svg(I.camera)) + '</div>' +
        '<div><input type="file" id="itImgFile" accept="image/*" data-act="pickImg" style="font-size:14px">' +
        '<div class="muted" style="font-size:13.5px;margin-top:8px">支持 jpg / png，图片会自动压缩后保存在本机</div></div>' +
      '</div></div>' +
    '<div class="modal-foot"><button class="btn" data-act="closeModal">取消</button>' +
      '<button class="btn btn-primary" data-act="saveItem">保存商品</button></div>');
}
function redeemModal(itemId){
  const it = data.shop.find(x => x.id === itemId); if(!it) return;
  const stuSel = mode === 'student'
    ? '<div class="field"><label>兑换人</label><input value="' + esc((stud(currentStudentId) || {}).name || '') + '" disabled style="height:48px;border:1px solid var(--line);border-radius:12px;padding:0 14px;font-size:15.5px;background:var(--bg-soft)"></div>'
    : '<div class="field"><label>选择兑换的学生</label><select data-act="redeemStu"><option value="">请选择…</option>' +
      data.students.map(s => '<option value="' + s.sid + '">' + esc(s.name) + '（金币 ' + fmtPts(honorOf(s.sid)) + '）</option>').join('') + '</select></div>';
  openModal('兑换「' + esc(it.name) + '」',
    stuSel + '<div class="impact" style="margin-top:18px">本次将消耗 <b>' + fmtPts(it.cost) + ' 金币</b>，确认后系统自动扣减并留存兑换记录（状态为待发放，发放礼物后可在商城页标记）。</div>' +
    '<div class="modal-foot"><button class="btn" data-act="closeModal">取消</button>' +
      '<button class="btn btn-primary" data-act="doRedeem" data-id="' + it.id + '">确认兑换</button></div>', 'sm');
}
async function doRedeem(itemId, sid){
  const it = data.shop.find(x => x.id === itemId); if(!it) return;
  sid = sid || (mode === 'student' ? currentStudentId : '');
  if(!sid){ toast('请先选择学生', 'warn'); return; }
  const s = stud(sid); if(!s) return;
  if(!apiReady){ toast('SQLite 服务未连接，无法兑换', 'err'); return; }
  const bal = honorOf(sid);
  if(r1(bal - it.cost) < 0){ toast(s.name + ' 的金币不足（当前 ' + fmtPts(bal) + ' 金币）', 'warn'); return; }
  if(it.stock === 0){ toast('「' + it.name + '」已兑完，请先在商城补充库存', 'warn'); return; }
  try{
    const out = await apiJSON('/api/redeem', {
      method:'POST',
      body:JSON.stringify({
        sid:sid, itemId:itemId,
        roundId:activeRound() ? activeRound().id : '',
        operator:mode
      })
    });
    const rec = out.result.record, rd = out.result.redeem, shop = out.result.shop;
    data.records.push(rec);
    data.redeems.push(rd);
    const idx = data.shop.findIndex(x => x.id === shop.id);
    if(idx >= 0) data.shop[idx] = shop;
    else data.shop.push(shop);
    toast(s.name + ' 兑换成功，扣除 ' + fmtPts(it.cost) + ' 金币，请向班主任领取');
    closeModal(); render();
  }catch(e){
    toast('兑换未完成：' + e.message, 'err');
  }
}
/* ═══════════════ 转盘动作 ═══════════════ */
let editingPrizeId = '';
function prizeModal(id){
  editingPrizeId = id || '';
  const p = id ? data.prizes.find(x => x.id === id) : null;
  openModal(p ? '编辑奖项' : '新增奖项',
    '<div class="form-grid">' +
      '<label class="field">奖项名称<input id="pzName" value="' + esc(p ? p.name : '') + '" placeholder="例如：免写一次作业券"></label>' +
      '<label class="field">所需消耗本轮个人分<input id="pzCost" type="number" min="0" step="0.1" value="' + (p ? fmtPts(p.cost) : 5) + '"></label>' +
      '<label class="field">额外奖励金币<input id="pzHonor" type="number" min="0" step="0.1" value="' + (p ? fmtPts(p.honor) : 0) + '"></label>' +
      '<label class="field">金币发放范围<select id="pzScope">' +
        '<option value="all"' + (p && p.scope === 'all' ? ' selected' : '') + '>全组每人各得</option>' +
        '<option value="one"' + (p && p.scope === 'one' ? ' selected' : '') + '>随机 1 人获得</option></select></label>' +
    '</div>' +
    '<div class="impact">奖励金币是为了让弱组同学也有收获：即使本轮小组分低，抽中的金币照样能攒起来兑换礼物。消耗分值支持 1 位小数。</div>' +
    '<div class="modal-foot"><button class="btn" data-act="closeModal">取消</button>' +
      '<button class="btn btn-primary" data-act="savePrize">保存奖项</button></div>');
}
function spinWheel(){
  if(spinning) return;
  const sel = $('#drawTarget');
  const gid = sel ? sel.value : '';
  const g = grp(gid);
  if(!g){ toast('请先选择参与对象', 'warn'); return; }
  if(!data.prizes.length){ toast('请先新增转盘奖项', 'warn'); return; }
  const pts = cyclePts(gid);
  const idx = Math.floor(Math.random() * data.prizes.length);
  const p = data.prizes[idx];
  if(r1(pts - p.cost) < 0){
    toast(g.name + ' 当前本轮小组分只有 ' + fmtPts(pts) + ' 分，抽中「' + p.name + '」需要 ' + fmtPts(p.cost) + ' 分，再攒攒吧', 'warn');
    return;
  }
  spinning = true;
  const seg = 360 / data.prizes.length;
  const target = -(idx * seg + seg / 2);
  const cur = ((wheelRot % 360) + 360) % 360;
  wheelRot += 360 * 5 + ((((target - cur) % 360) + 360) % 360);
  const gEl = document.querySelector('.wheel-svg > g');
  if(gEl) gEl.style.transform = 'rotate(' + wheelRot + 'deg)';
  toast('转盘飞速旋转中…');
  setTimeout(() => {
    const honorNote = applyDraw(g, p);
    spinning = false;
    openModal('抽奖结果',
      '<div style="text-align:center">' + svgS(I.sparkle, 56, 'stroke:#B08A3C;fill:none;stroke-width:1.5') + '</div>' +
      '<div style="text-align:center;font-size:15px;color:var(--muted)">' + esc(g.name) + ' 抽中</div>' +
      '<div style="text-align:center;font-size:30px;font-weight:900;color:var(--ink);margin:10px 0 4px">' + esc(p.name) + '</div>' +
      '<div style="text-align:center;font-size:15px;color:var(--ink-soft)">消耗本轮个人分 ' + fmtPts(p.cost) + ' 分' +
        (honorNote ? '<br>额外奖励：' + esc(honorNote) : '') + '</div>' +
      '<div class="impact" style="margin-top:20px">抽奖记录已自动保存到存档，可在「存档与统计」查看。</div>' +
      '<div class="modal-foot"><button class="btn btn-primary" data-act="closeModal">知道了</button></div>', 'sm');
    render();
  }, 4200);
}
function applyDraw(g, p){
  const rid = activeRound() ? activeRound().id : '';
  const ts = Date.now(), batch = uid();
  /* 新模型：小组分 = 组内个人分之和，因此抽奖消耗按「组内每人各扣一份」记录，
     这样小组分自动减少 人数 × cost，且明细里每人都有据可查。 */
  const costPer = r1(p.cost);
  if(costPer > 0){
    members(g.id).forEach(m => {
      const rec = {id:uid(), ts:ts, kind:'score', dim:'personal', delta:r1(-costPer), reason:'转盘消耗：' + p.name,
        sid:m.sid, gid:g.id, roundId:rid, batch:batch, operator:'wheel'};
      data.records.push(rec); queuePut('records', rec);
    });
  }
  let note = '';
  if(p.honor > 0){
    let targets = members(g.id);
    if(p.scope === 'one' && targets.length > 1) targets = [targets[Math.floor(Math.random() * targets.length)]];
    targets.forEach(m => {
      const r2 = {id:uid(), ts:ts, kind:'score', dim:'honor', delta:r1(p.honor), reason:'转盘奖励：' + p.name,
        sid:m.sid, gid:g.id, roundId:'', batch:batch, operator:'wheel'};
      data.records.push(r2); queuePut('records', r2);
    });
    note = targets.map(m => m.name).join('、') + ' 金币 +' + fmtPts(p.honor) + ' 个';
  }
  const d = {id:uid(), ts:ts, gid:g.id, groupName:g.name, prizeName:p.name, cost:r1(p.cost), honor:r1(p.honor),
    roundId:rid, memberNames:members(g.id).map(m => m.name)};
  data.draws.push(d); queuePut('draws', d);
  return note;
}

/* ═══════════════ 许愿池动作 ═══════════════ */
function newWishModal(){
  openModal('代学生录入愿望',
    '<div class="field"><label>学生</label><select id="wStu"><option value="">请选择…</option>' +
      data.students.map(s => '<option value="' + s.sid + '">' + esc(s.name) + '</option>').join('') + '</select></div>' +
    '<div class="field" style="margin-top:18px"><label>愿望内容</label><textarea id="wText" placeholder="例如：申请一次换座位 / 想和同桌一起做值日"></textarea></div>' +
    '<div class="modal-foot"><button class="btn" data-act="closeModal">取消</button>' +
      '<button class="btn btn-primary" data-act="saveWish">保存愿望</button></div>', 'sm');
}
async function submitWish(){
  if(mode !== 'student' || !currentStudentId){ toast('请先在学生端选择自己的名字', 'warn'); return; }
  const el = $('#wishText');
  const text = el ? el.value.trim() : '';
  if(!text){ toast('先写下你的愿望吧', 'warn'); return; }
  try{
    const out = await apiJSON('/api/student-wish', {
      method:'POST',
      body:JSON.stringify({sid:currentStudentId,text:text})
    });
    data.wishes.push(out.wish);
    toast('愿望已提交，等班主任查看');
    render();
  }catch(err){
    toast('愿望提交失败：' + err.message, 'err', 3000);
  }
}
function wishReplyModal(id){
  const w = data.wishes.find(x => x.id === id); if(!w) return;
  openModal('回复愿望',
    '<div class="impact">' + esc((stud(w.sid) || {}).name || '') + '：' + esc(w.text) + '</div>' +
    '<div class="field" style="margin-top:18px"><label>班主任回复</label><textarea id="wReply" placeholder="例如：已了解，本周五安排换座">' + esc(w.reply || '') + '</textarea></div>' +
    '<div class="modal-foot"><button class="btn" data-act="closeModal">取消</button>' +
      '<button class="btn btn-primary" data-act="saveReply" data-id="' + id + '">保存回复</button></div>', 'sm');
}
/* ── 抽取本轮心愿：从「待兑现且未被抽中」的愿望里随机抽 1 条 ── */
let wishing = false;
function drawWish(){
  if(mode !== 'teacher'){ toast('抽取心愿由班主任操作', 'warn'); return; }
  if(wishing) return;
  const pool = wishPool();
  const notDone = data.wishes.filter(w => w.status !== 'done').length;
  if(!pool.length){
    toast(notDone ? '待兑现的 ' + notDone + ' 条愿望都抽过了，先兑现或放回几条再抽' : '愿望池里还没有待兑现的愿望', 'warn');
    return;
  }
  const w = pool[Math.floor(Math.random() * pool.length)];
  const rid = activeRound() ? activeRound().id : '';
  w.drawn = true; w.drawnAt = Date.now(); w.drawnRoundId = rid;
  upsert('wishes', w);
  wishing = true;

  openModal('抽取本轮心愿',
    '<div class="draw-stage">' +
      '<div class="muted" style="font-size:15px">正在从 ' + pool.length + ' 条待兑现愿望中抽取…</div>' +
      '<div class="draw-roll rolling" id="drawRoll">抽取中…</div>' +
      '<div class="muted" style="font-size:14px;margin-top:6px">心愿正在飞向你</div>' +
    '</div>', 'sm');

  const names = pool.map(x => (stud(x.sid) || {}).name || '—');
  const rollTimer = setInterval(() => {
    const el = $('#drawRoll');
    if(!el){ clearInterval(rollTimer); return; }
    el.textContent = names[Math.floor(Math.random() * names.length)];
  }, 90);

  setTimeout(() => {
    clearInterval(rollTimer);
    wishing = false;
    const rn = rid ? ((data.rounds.find(x => x.id === rid) || {}).name || '') : '';
    const left = wishPool().length;
    openModal('本轮心愿 · 已抽中',
      '<div class="draw-stage">' + svgS(I.sparkle, 52, 'stroke:#B08A3C;fill:none;stroke-width:1.5') +
        '<div class="muted" style="font-size:15px;margin-top:2px">本轮心愿来自</div>' +
        '<div class="draw-name">' + esc((stud(w.sid) || {}).name || '—') + '</div>' +
        '<div class="draw-text">「' + esc(w.text) + '」</div>' +
        '<div class="muted" style="font-size:14px;margin-top:14px">抽中时间：' + fmtTime(w.drawnAt) + (rn ? ' · ' + esc(rn) : '') + '</div>' +
      '</div>' +
      '<div class="impact" style="margin-top:20px">已标记为「本轮心愿」，这条愿望不会重复被抽中。' +
        (left ? '还有 ' + left + ' 条待兑现愿望可以继续抽取。' : '待兑现的愿望都抽过了，可先把这条兑现，或放回几条再抽。') +
        '<br>抽取与兑现信息永久留存，可在下方「心愿抽取记录」和「存档与统计」里查看。</div>' +
      '<div class="modal-foot">' +
        '<button class="btn" data-act="wishUndraw" data-id="' + w.id + '">' + svg(I.refresh) + '放回许愿池</button>' +
        '<button class="btn btn-primary" data-act="wishDone" data-id="' + w.id + '">' + svg(I.check) + '标记已兑现</button>' +
        '<button class="btn" data-act="closeModal">先关掉</button></div>', 'sm');
    toast('已抽中本轮心愿：' + ((stud(w.sid) || {}).name || '') + '「' + String(w.text).slice(0, 12) + '」', 'gold');
    render();
  }, 1900);
}
async function undrawAll(){
  const drawn = drawnWishes();
  if(!drawn.length){ toast('当前没有待兑现的本轮心愿', 'warn'); return; }
  const ok = await askConfirm('放回许愿池',
    '<div class="impact">将把 <b>' + drawn.length + ' 条</b>「本轮心愿」的抽取标记清除，让它们重新参与抽取。<br>' +
    '愿望本身、抽中时间记录都不会删除（已兑现的愿望不受影响）。</div>', '放回全部');
  if(!ok) return;
  drawn.forEach(w => { w.drawn = false; w.drawnAt = null; w.drawnRoundId = null; upsert('wishes', w); });
  toast('已放回 ' + drawn.length + ' 条，可重新抽取');
  render();
}

/* ═══════════════ 轮次与存档动作 ═══════════════ */
async function resetRound(){
  const r = activeRound();
  if(!r){ toast('没有进行中的轮次', 'warn'); return; }
  const top = rankList('team', r)[0], topS = rankList('solo', r)[0];
  const ok = await askConfirm('重置并开启新一轮 PK',
    '<div class="impact">当前轮次：<b>' + esc(r.name) + '</b><br>' +
    '多人小组榜首：<b>' + (top ? esc(top.name) + '（' + fmtPts(top.pts) + ' 分）' : '—') + '</b><br>' +
    '独立小队榜首：<b>' + (topS ? esc(topS.name) + '（' + fmtPts(topS.pts) + ' 分）' : '—') + '</b><br><br>' +
    '重置后本轮个人分与小组分清零并自动存档，可随时在「存档与统计」回看。<br>' +
    '<b>金币不受影响，不会清零。</b>新周期里每个人的个人分从 0 开始，小组分也随之归零。</div>', '开启新一轮');
  if(!ok) return;
  const teamSnap = rankList('team', r).map(x => ({gid:x.gid, name:x.name, pts:r1(x.pts), type:'team'}));
  const soloSnap = rankList('solo', r).map(x => ({gid:x.gid, name:x.name, pts:r1(x.pts), type:'solo'}));
  r.status = 'closed'; r.closedAt = Date.now(); r.snapshot = teamSnap.concat(soloSnap);
  upsert('rounds', r);
  const nr = {id:uid(), seq:(r.seq || 1) + 1, name:'第 ' + ((r.seq || 1) + 1) + ' 轮 PK', startAt:Date.now(), status:'active', snapshot:null};
  data.rounds.push(nr); queuePut('rounds', nr);
  rankRoundId = nr.id;
  toast('已开启「' + nr.name + '」，本轮个人分与小组分从 0 开始');
  render();
}

/* ── 删除某个周期的数据（2026-09 新增）────────────────────
   只删该轮次的积分记录（个人分）与榜单快照，**金币一律保留**。
   不能删除「进行中」的轮次（否则会失去当前周期容器），
   必须先重置开启新一轮，再删除已存档的旧周期。 */
async function deleteRound(rid){
  const r = data.rounds.find(x => x.id === rid);
  if(!r){ toast('找不到该周期', 'warn'); return; }
  if(r.status === 'active'){ toast('进行中的周期不能删除，请先「开启新一轮」', 'warn'); return; }

  const recs = data.records.filter(x => x.kind === 'score' && x.roundId === rid &&
    (x.dim === 'personal' || x.dim === 'cycle'));
  const redeems = data.redeems.filter(x => x.roundId === rid).length;
  const draws  = data.draws.filter(x => x.roundId === rid).length;
  const honors = data.records.filter(x => x.kind === 'score' && x.dim === 'honor' && x.roundId === rid).length;

  const ok = await askConfirm('⚠ 删除周期「' + r.name + '」的数据',
    '<div class="impact">周期：<b>' + esc(r.name) + '</b><br>' +
    '时间：' + fmtTime(r.startAt) + ' ~ ' + (r.closedAt ? fmtTime(r.closedAt) : '—') + '<br><br>' +
    '将删除该周期的：<br>' +
    '· 本轮个人分记录 <b>' + recs.length + '</b> 条（小组分由个人分自动加总，随之消失）<br>' +
    '· 榜单快照 ' + ((r.snapshot || []).length) + ' 条<br>' +
    (redeems ? '· 该周期兑换记录 <b>' + redeems + '</b> 条（金币不退还，需自行核对）<br>' : '') +
    (draws ? '· 该周期转盘抽奖记录 <b>' + draws + '</b> 条<br>' : '') +
    '<br><b style="color:var(--ok)">金币（背包里的永久积分）不受影响，' + (honors ? '该周期的 ' + honors + ' 条金币记录同样保留。' : '全部保留。') + '</b><br>' +
    '<span class="muted" style="font-size:13px">删除后该周期将从轮次列表消失，此操作不可撤销。</span></div>', '确认删除');
  if(!ok) return;

  /* 二次确认：防止误点造成整轮成绩丢失 */
  const ok2 = await askConfirm('再次确认删除',
    '<div class="impact">即将永久删除周期 <b>' + esc(r.name) + '</b> 的本轮个人分记录与榜单快照。<br>' +
    '<b style="color:var(--ok)">金币（背包）不受影响。</b><br>确定要继续吗？</div>', '我确定，永久删除');
  if(!ok2) return;

  /* 1. 删该周期积分记录 */
  const ids = data.records.filter(x => x.roundId === rid &&
    (x.dim === 'personal' || x.dim === 'cycle')).map(x => x.id);
  ids.forEach(id => {
    const i = data.records.findIndex(x => x.id === id);
    if(i >= 0) data.records.splice(i, 1);
    queueDel('records', id);
  });
  /* 2. 删该周期转盘 / 兑换记录 */
  data.redeems.filter(x => x.roundId === rid).forEach(x => {
    const i = data.redeems.findIndex(y => y.id === x.id);
    if(i >= 0) data.redeems.splice(i, 1);
    queueDel('redeems', x.id);
  });
  data.draws.filter(x => x.roundId === rid).forEach(x => {
    const i = data.draws.findIndex(y => y.id === x.id);
    if(i >= 0) data.draws.splice(i, 1);
    queueDel('draws', x.id);
  });
  /* 3. 删轮次本身 */
  const ri = data.rounds.findIndex(x => x.id === rid);
  if(ri >= 0) data.rounds.splice(ri, 1);
  queueDel('rounds', rid);

  if(rankRoundId === rid) rankRoundId = (activeRound() || {}).id || '';
  await persistAll();
  toast('已删除周期「' + r.name + '」的数据，金币未受影响');
  render();
}
function reverseRecord(id){
  const r = data.records.find(x => x.id === id); if(!r || r.kind !== 'score') return;
  const n = {id:uid(), ts:Date.now(), kind:'score', dim:r.dim, delta:r1(-r.delta), reason:'冲正：' + r.reason,
    sid:r.sid, gid:r.gid, roundId:r.roundId, batch:uid(), operator:'teacher'};
  data.records.push(n); queuePut('records', n);
  r.reversed = true; upsert('records', r);
  toast('已写入冲正记录，原记录仍保留');
  render();
}

/* ═══════════════ 卡片上「直接填最终分数」 ═══════════════ */
/* 场景：计分表上钟佳雯最终 14.5 分 → 卡片上「填分」框里直接敲 14.5 → 回车/点✓ */
function cycleFillDim(){                      // 循环切换这条分数记到哪一套体系
  const i = FILL_ORDER.indexOf(qk.fillDim);
  qk.fillDim = FILL_ORDER[(i + 1) % FILL_ORDER.length];
  const fd = FILL_DIMS[qk.fillDim];
  $$('#qGrid .qfill').forEach(box => {
    const card = box.closest('.qcard'); if(!card) return;
    const sid = card.dataset.sid;
    const btn = box.querySelector('.qf-dim'), inp = box.querySelector('.qf-in');
    if(btn) btn.textContent = fd.short;
    if(inp){ inp.value = fmtPts(fd.get(sid)); inp.classList.remove('dirty'); }
    const ok = box.querySelector('.qf-ok'); if(ok) ok.disabled = true;
  });
  toast('「填分」现在改的是：' + fd.label, 'info', 1800);
}
function fillDirty(inp){                      // 输入框内容与当前净值不同 → 标脏
  const sid = inp.dataset.qfill;
  const fd = FILL_DIMS[qk.fillDim] || FILL_DIMS.personal;
  const want = parsePts(inp.value);
  const dirty = inp.value.trim() !== '' && isFinite(want) && want !== fd.get(sid);
  inp.classList.toggle('dirty', dirty);
  const ok = inp.closest('.qfill').querySelector('.qf-ok');
  if(ok) ok.disabled = !dirty;
  return dirty;
}
function fillScore(sid, rawVal, srcEl){
  const s = stud(sid); if(!s) return false;
  if(READONLY){ toast('这是一份只读离线副本，不能修改数据', 'warn'); return false; }
  const inp = srcEl || document.querySelector('input[data-qfill="' + sid + '"]');
  const raw = rawVal == null ? (inp ? inp.value : '') : rawVal;
  const want = parsePts(raw);
  if(!isFinite(want) || isNaN(want)){ toast('请填一个数字，例如 14.5', 'warn'); if(inp) inp.focus(); return false; }
  const val = r1(Math.max(-9999, Math.min(99999, want)));
  const k = qk.fillDim;
  const fd = FILL_DIMS[k] || FILL_DIMS.personal;
  const now = fd.get(sid);
  const diff = r1(val - now);
  if(!diff){
    toast(s.name + ' 的' + fd.label + '本来就是 ' + fmtPts(now) + ' 分，没有变化', 'info', 1900);
    if(inp){ inp.value = fmtPts(now); inp.classList.remove('dirty'); const ok = inp.closest('.qfill').querySelector('.qf-ok'); if(ok) ok.disabled = true; }
    return false;
  }
  const rid = (activeRound() || {}).id || '';
  const r = {id:uid(), ts:Date.now(), kind:'score', dim:k, delta:diff,
    reason:'卡片直接填分（' + fmtPts(now) + ' → ' + fmtPts(val) + '）',
    sid:sid, gid:'', roundId:(k === 'personal' || k === 'cycle') ? rid : '', batch:uid(),
    operator:'teacher', manualSet:true};
  data.records.push(r); queuePut('records', r);
  qk.last = null;                              // 填分不是「这一次加减」，不能一键撤回
  if(inp){ inp.value = fmtPts(val); inp.classList.remove('dirty'); const ok = inp.closest('.qfill').querySelector('.qf-ok'); if(ok) ok.disabled = true; }
  toast(s.name + ' 的' + fd.label + '已改为 ' + fmtPts(val) + ' 分（' + (diff > 0 ? '加' : '减') + fmtPts(Math.abs(diff)) + '，补写 1 条记录）');
  refreshQCard(sid);
  refreshQUndo();
  if(currentView !== 'quick') render(); else { const ub = document.getElementById('qUndoBox'); if(ub) ub.innerHTML = undoBarHTML(); }
  return true;
}
function fillAllZero(){                        // 批量：把「填分」这一套体系全班归零
  const fd = FILL_DIMS[qk.fillDim] || FILL_DIMS.personal;
  askConfirm('把全班的「' + fd.label + '」都改成 0？',
    '操作对象：<b>' + fd.label + '</b>。将对<b>全部 ' + data.students.length + ' 名学生</b>的这一条分数归零。' +
    '系统会用「补写冲正记录」的方式实现，<b>原始记录全部保留</b>，随时可在明细里看到这次调整。',
    '确认归零').then(ok => {
      if(!ok) return;
      const n = zeroOutStudents(data.students.map(s => s.sid), [qk.fillDim], '卡片填分批量归零');
      render();
      toast(n ? '已把全班「' + fd.label + '」归零（补写 ' + n + ' 条冲正记录）'
              : '全班「' + fd.label + '」本来就都是 0，未写入记录');
    });
}

/* ═══════════════ 手动设定分数（点学生直接填数字）═══════════════ */
let ss = null;   // {sid, vals:{cycle,honor,personal}, note}
function openSetScore(sid){
  const s = stud(sid); if(!s) return;
  if(READONLY){ toast('这是一份只读离线副本，不能修改数据', 'warn'); return; }
  ss = {sid:sid, vals:{cycle:cycleOfStudent(sid), honor:honorOf(sid), personal:personalOf(sid)}, note:''};
  renderSetScore();
}
function renderSetScore(){
  const s = stud(ss.sid); if(!s){ closeModal(); return; }
  const cur = {cycle:cycleOfStudent(ss.sid), honor:honorOf(ss.sid), personal:personalOf(ss.sid)};
  const field = (k, label, hint) => {
    const now = cur[k], want = ss.vals[k];
    const diff = r1(want - now);
    const diffTxt = diff === 0 ? '<span class="muted">不变</span>'
      : '<span style="color:' + (diff > 0 ? 'var(--success)' : 'var(--danger)') + ';font-weight:800">' +
        (diff > 0 ? '将 +' + fmtPts(diff) : '将 ' + fmtPts(diff)) + ' 分</span>';
    return '<div class="ss-row"><div class="ss-info"><b>' + label + '</b><span class="muted">' + hint +
      '<br>当前：' + fmtPts(now) + ' 分</span></div>' +
      '<input class="ss-input" type="number" step="0.1" id="ssv_' + k + '" data-ssv="' + k + '" value="' + fmtPts(want) + '">' +
      '<div class="ss-diff">' + diffTxt + '</div></div>';
  };
  openModal('手动设定「' + esc(s.name) + '」的分数',
    '<div class="notice" style="margin-bottom:18px">' + svg(I.keypad) + '<div>' +
      '直接把每个分数<b>改成你要的数字</b>（支持 1 位小数），保存后系统会自动补写一条差额记录（差值）来达成。' +
      '比如金币原来是 12，你填 20，就会自动加 8 个；填 5 就会自动减 7 个。<br>' +
      '<b>原始记录全部保留</b>，明细里能看到这条调整。</div></div>' +
    '<div class="ss-wrap">' +
      field('personal','个人分（本轮）', '每周期从零开始 · 决定小组分与个人排名') +
      field('honor',    '金币',           '永不清零 · 存在背包里，用于兑换礼物') +
    '</div>' +
    '<div class="field" style="margin-top:16px"><label>调整说明（选填）</label>' +
      '<input id="ssNote" placeholder="例如：手工核对班级计分表" value="' + esc(ss.note) + '" ' +
      'style="height:46px;border:1px solid var(--line);border-radius:12px;padding:0 14px;font-size:15px;font-family:inherit;width:100%"></div>' +
    '<div class="modal-foot"><button class="btn" data-act="ssZero">全部设为 0</button>' +
      '<button class="btn" data-act="closeModal">取消</button>' +
      '<button class="btn btn-primary" data-act="ssSave">保存</button></div>', 'sm');
}
function saveSetScore(){
  const s = stud(ss.sid); if(!s) return;
  const cur = {cycle:cycleOfStudent(ss.sid), honor:honorOf(ss.sid), personal:personalOf(ss.sid)};
  const rid = (activeRound() || {}).id || '';
  const note = (ss.note || '').trim();
  const batch = uid(); let n = 0;
  ['personal','honor'].forEach(dim => {
    const want = r1(Math.max(-9999, Math.min(99999, parsePts(ss.vals[dim]) || 0)));
    const diff = r1(want - cur[dim]);
    if(!diff) return;
    const r = {id:uid(), ts:Date.now(), kind:'score', dim:dim, delta:diff,
      reason:(note || '手动设定分数') + '（' + fmtPts(cur[dim]) + ' → ' + fmtPts(want) + '）',
      sid:ss.sid, gid:'', roundId:(dim === 'personal' || dim === 'cycle') ? rid : '', batch:batch,
      operator:'teacher', manualSet:true};
    data.records.push(r); queuePut('records', r);
    n += 1;
  });
  closeModal();
  if(!n){ toast('分数没有变化，未写入任何记录'); return; }
  toast('已更新 ' + s.name + ' 的分数（补写 ' + n + ' 条调整记录）');
  render();
}

/* ═══════════════ 名册表格里直接改分数 ═══════════════ */
/* 收集表格里所有被改动的单元格（与当前净值不同即为改动）*/
function gridChanges(){
  const rid = (activeRound() || {}).id || '';
  const out = [];
  $$('.grid-input').forEach(el => {
    const sid = el.dataset.sid, dim = el.dataset.grid;
    const cur = dim === 'honor' ? honorOf(sid) : personalOf(sid);
    const want = parsePts(el.value);
    if(!isFinite(want) || isNaN(want)) return;
    if(want !== cur) out.push({sid:sid, dim:dim, from:cur, to:want, delta:r1(want - cur),
      roundId:(dim === 'personal' || dim === 'cycle') ? rid : ''});
  });
  return out;
}
function markGridDirty(){
  const n = gridChanges().length;
  const el = document.getElementById('gridDirty');
  $$('.grid-input').forEach(i => {
    const sid = i.dataset.sid, dim = i.dataset.grid;
    const cur = dim === 'honor' ? honorOf(sid) : personalOf(sid);
    const want = parsePts(i.value);
    i.classList.toggle('dirty', isFinite(want) && !isNaN(want) && want !== cur);
  });
  if(el) el.innerHTML = n ? '有 <b style="color:var(--brand)">' + n + '</b> 处改动尚未保存' : '';
  return n;
}
function saveGrid(){
  if(READONLY){ toast('这是一份只读离线副本，不能修改数据', 'warn'); return; }
  const chs = gridChanges();
  if(!chs.length){ toast('表格里没有需要保存的改动'); return; }
  const batch = uid();
  chs.forEach(c => {
    const s = stud(c.sid); if(!s) return;
    const r = {id:uid(), ts:Date.now(), kind:'score', dim:c.dim, delta:c.delta,
      reason:'表格设定分数（' + fmtPts(c.from) + ' → ' + fmtPts(c.to) + '）',
      sid:c.sid, gid:'', roundId:c.roundId, batch:batch, operator:'teacher', manualSet:true};
    data.records.push(r); queuePut('records', r);
  });
  const people = new Set(chs.map(c => c.sid)).size;
  toast('已保存 ' + chs.length + ' 处改动，涉及 ' + people + ' 名同学');
  render();
}
function gridReset(){ toast('已撤销未保存的改动'); render(); }

/* ═══════════════ 积分清零（补写冲正，不删原记录）═══════════════ */
const ZERO_DIMS = [['personal','个人分（本轮）'],['honor','金币（永久）']];

/* 计算某学生在指定维度上的当前净值（正向减去已冲正） */
function dimBalance(sid, dim, roundId){
  const recs = data.records.filter(r => r.kind === 'score' && r.sid === sid && r.dim === dim &&
    ((dim !== 'personal' && dim !== 'cycle') || r.roundId === (roundId || (activeRound() || {}).id)));
  return sum(recs, r => r.delta);
}

/* 把一批学生的指定维度清零：为每人补写一条等于「当前净值取负」的冲正记录 */
function zeroOutStudents(sids, dims, label){
  if(READONLY){ toast('这是一份只读离线副本，不能修改数据', 'warn'); return 0; }
  if(!sids.length || !dims.length) return 0;
  const rid = (activeRound() || {}).id || '';
  const batch = uid(); let n = 0;
  sids.forEach(sid => {
    dims.forEach(dim => {
      const bal = dimBalance(sid, dim, rid);
      if(!bal) return;                                   // 本来就是 0，不必写空记录
      const r = {id:uid(), ts:Date.now(), kind:'score', dim:dim, delta:r1(-bal),
        reason:label || '清零', sid:sid, gid:'', roundId:(dim === 'personal' || dim === 'cycle') ? rid : '',
        batch:batch, operator:'teacher', zeroMark:true};
      data.records.push(r); queuePut('records', r);
      n += 1;
    });
  });
  return n;
}

/* 单个学生清零（确认框 → 执行）*/
async function zeroStudent(sid){
  const s = stud(sid); if(!s) return;
  const bal = ZERO_DIMS.map(d => {
    const v = dimBalance(sid, d[0]);
    return '<tr><td>' + d[1] + '</td><td class="num" style="font-weight:800">' + fmtPts(v) + '</td>' +
      '<td class="num" style="color:var(--danger);font-weight:800">→ 0</td></tr>';
  }).join('');
  const hasAny = ZERO_DIMS.some(d => dimBalance(sid, d[0]) !== 0);
  const ok = await askConfirm('把「' + s.name + '」的积分清零',
    '<div class="impact">清零后该同学的三个分数都会变成 <b>0</b>：' +
    '<div class="table-wrap" style="margin:12px 0"><table class="table"><thead><tr><th>积分体系</th><th class="num">当前</th><th class="num">清零后</th></tr></thead>' +
    '<tbody>' + bal + '</tbody></table></div>' +
    (!hasAny ? '<b>该同学目前所有分数都已经是 0，无需清零。</b><br>' : '') +
    '清零采用<b>补写冲正记录</b>的方式：原记录不会删除，明细里会多出一条「清零」记录，' +
    '分数归零但历史完整可查。</div>', '确认清零');
  if(!ok || !hasAny) return;
  const n = zeroOutStudents([sid], ['personal','honor'], '清零：' + s.name);
  toast('已把 ' + s.name + ' 的积分清零（补写 ' + n + ' 条冲正记录）');
  render();
}

/* 全班学生清零（危险操作，二次确认）*/
async function zeroAllStudents(){
  if(READONLY){ toast('这是一份只读离线副本，不能修改数据', 'warn'); return; }
  const rows = ZERO_DIMS.map(d => {
    const total = sum(data.students, s => dimBalance(s.sid, d[0]));
    return '<tr><td>' + d[1] + '</td><td class="num" style="font-weight:800">' + fmtPts(total) + '</td>' +
      '<td class="num" style="color:var(--danger);font-weight:800">→ 0</td></tr>';
  }).join('');
  const ok1 = await askConfirm('把全班所有学生的积分清零',
    '<div class="impact">这会清掉 <b>全班 ' + data.students.length + ' 名同学</b>的<b>全部三个分数</b>：' +
    '<div class="table-wrap" style="margin:12px 0"><table class="table"><thead><tr><th>积分体系</th><th class="num">全班合计</th><th class="num">清零后</th></tr></thead>' +
    '<tbody>' + rows + '</tbody></table></div>' +
    '<b>商城兑换记录、许愿池、轮次存档都不会受影响。</b><br>' +
    '原记录全部保留，会补写冲正记录。这个操作通常用于新学期重新开始。</div>', '我确定，下一步');
  if(!ok1) return;
  const ok2 = await askConfirm('最后确认一次',
    '<div class="impact" style="border-color:var(--danger)">你正在执行<b>全班清零</b>，' +
    '全班 ' + data.students.length + ' 名同学的本轮个人分与金币都会归零。<br><br>' +
    '如果只是想开始新一轮小组 PK，请改用「<b>重置并开启新一轮</b>」——那样只清本轮个人分（小组分随之归零），不动金币。<br><br>' +
    '确定要全班清零吗？</div>', '确定清零全班');
  if(!ok2) return;
  const n = zeroOutStudents(data.students.map(s => s.sid), ['personal','honor'], '全班清零');
  toast('已把全班 ' + data.students.length + ' 名同学的积分清零（补写 ' + n + ' 条冲正记录）');
  render();
}

/* 按小组清零 */
async function zeroGroup(gid){
  const g = grp(gid); if(!g) return;
  const ms = members(gid);
  if(!ms.length){ toast('这个小组还没有成员', 'warn'); return; }
  const names = ms.map(m => esc(m.name)).join('、');
  const ok = await askConfirm('把「' + g.name + '」全组清零',
    '<div class="impact">把 <b>' + ms.length + ' 名成员</b>的全部三个分数清零：<br>' +
    '<span class="muted" style="font-size:14.5px">' + names + '</span><br><br>' +
    '清零采用补写冲正记录的方式，原记录保留。</div>', '确认清零');
  if(!ok) return;
  const n = zeroOutStudents(ms.map(m => m.sid), ['personal','honor'], '清零：' + g.name);
  toast('已把「' + g.name + '」全组清零（' + ms.length + ' 人 · ' + n + ' 条冲正）');
  render();
}

/* ═══════════════ 导入中心：表格 / 图片 ═══════════════ */
let imp = null, avTarget = '';
/* 极简分隔文本解析：支持引号包裹；分隔符自动识别 \t , ，、 ； ; */
function parseDelimitedText(text, delim){
  const rows = []; let cur = [], f = '', q = false;
  for(let i = 0; i < text.length; i++){
    const ch = text[i];
    if(q){
      if(ch === '"'){ if(text[i+1] === '"'){ f += '"'; i += 1; } else q = false; }
      else f += ch;
    }else if(ch === '"'){ q = true; }
    else if(ch === delim){ cur.push(f); f = ''; }
    else if(ch === '\n'){ cur.push(f); rows.push(cur); cur = []; f = ''; }
    else f += ch;
  }
  if(f !== '' || cur.length){ cur.push(f); rows.push(cur); }
  return rows;
}
function parseGrid(text){
  text = String(text == null ? '' : text).replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  if(!text.trim()) return [];
  /* 逐行切分：每行各自判断分隔符。
     老师的来源很杂（Excel 是 Tab、微信提取常是空格或逗号、手写可能是「，」），
     不能只按整段取样定一个分隔符，否则「钟佳雯 5」和「杨凯迪,3」混在一起就没法解析。 */
  const lines = text.split('\n').map(l => l.trim()).filter(Boolean);
  return lines.map(l => {
    /* ① 有 Tab 就按 Tab 切 */
    if(l.indexOf('\t') >= 0) return l.split('\t').map(c => c.trim()).filter((c, i, a) => !(c === '' && i === a.length - 1));
    /* ② 有逗号/顿号/分号就按标点切 */
    if(/[,，、;；]/.test(l)) return l.split(/[,，、;；]/).map(c => c.trim()).filter((c, i, a) => !(c === '' && i === a.length - 1));
    /* ③ 否则按空白切（含全角空格） */
    const bySpace = l.split(/[ \u3000]+/).filter(Boolean);
    if(bySpace.length >= 2) return bySpace;
    /* ④ 连不上任何分隔符的单行，按「中文姓名 + 数字」拆，例如「钟佳雯5」「钟佳雯 5分」「薛媛 4.5」 */
    const m = l.match(/^(.+?)[\s]*([+\-]?\d+(?:\.\d+)?)[\s]*分?$/);
    if(m) return [m[1].trim(), m[2]];
    return [l];
  });
}
function colLetterIdx(ref){
  const s = String(ref || '').replace(/[^A-Za-z]/g, '').toUpperCase();
  let n = 0;
  for(let i = 0; i < s.length; i++) n = n * 26 + (s.charCodeAt(i) - 64);
  return Math.max(0, n - 1);
}
/* 最小 .xlsx 读取：ZIP 中央目录 + DecompressionStream('deflate-raw')，只取第 1 张工作表 */
async function xlsxToTsv(file){
  if(typeof DecompressionStream === 'undefined') throw new Error('NO_INFLATE');
  const u8 = new Uint8Array(await file.arrayBuffer());
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  let eocd = -1;
  const from = Math.max(0, u8.length - 66000);
  for(let i = u8.length - 22; i >= from; i--){ if(dv.getUint32(i, true) === 0x06054b50){ eocd = i; break; } }
  if(eocd < 0) throw new Error('BAD_ZIP');
  const cnt = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  const files = {};
  for(let i = 0; i < cnt; i++){
    if(dv.getUint32(p, true) !== 0x02014b50) throw new Error('BAD_ZIP');
    const nl = dv.getUint16(p + 28, true), el = dv.getUint16(p + 30, true), cl = dv.getUint16(p + 32, true);
    const nm = new TextDecoder('utf-8').decode(u8.subarray(p + 46, p + 46 + nl));
    files[nm] = {method:dv.getUint16(p + 10, true), csize:dv.getUint32(p + 20, true), off:dv.getUint32(p + 42, true)};
    p += 46 + nl + el + cl;
  }
  const readEntry = async nm => {
    const f = files[nm]; if(!f) return '';
    if(dv.getUint32(f.off, true) !== 0x04034b50) throw new Error('BAD_ZIP');
    const nl = dv.getUint16(f.off + 26, true), el = dv.getUint16(f.off + 28, true);
    const st = f.off + 30 + nl + el;
    const raw = u8.subarray(st, st + f.csize);
    if(f.method === 0) return new TextDecoder('utf-8').decode(raw);
    const s = new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    return await new Response(s).text();
  };
  const shared = [];
  const ssXml = await readEntry('xl/sharedStrings.xml');
  if(ssXml){
    const doc = new DOMParser().parseFromString(ssXml, 'application/xml');
    Array.prototype.slice.call(doc.getElementsByTagName('si')).forEach(si => {
      let t = '';
      Array.prototype.slice.call(si.getElementsByTagName('t')).forEach(x => {
        const pn = x.parentNode && x.parentNode.nodeName;
        if(pn === 'si' || pn === 'r') t += x.textContent;
      });
      shared.push(t);
    });
  }
  const sheetName = files['xl/worksheets/sheet1.xml'] ? 'xl/worksheets/sheet1.xml'
    : Object.keys(files).filter(k => /^xl\/worksheets\/sheet\d+\.xml$/.test(k)).sort()[0];
  if(!sheetName) throw new Error('BAD_SHEET');
  const sdoc = new DOMParser().parseFromString(await readEntry(sheetName), 'application/xml');
  const lines = [];
  Array.prototype.slice.call(sdoc.getElementsByTagName('row')).forEach(r => {
    const cells = [];
    Array.prototype.slice.call(r.getElementsByTagName('c')).forEach(c => {
      const ci = colLetterIdx(c.getAttribute('r'));
      const t = c.getAttribute('t');
      let v = '';
      if(t === 'inlineStr'){ const ts = c.getElementsByTagName('t'); if(ts.length) v = ts[0].textContent; }
      else{
        const vs = c.getElementsByTagName('v');
        if(vs.length){ v = vs[0].textContent; if(t === 's') v = shared[parseInt(v, 10)] || ''; }
      }
      cells[ci] = v;
    });
    const line = [];
    for(let i = 0; i < cells.length; i++) line.push(cells[i] == null ? '' : cells[i]);
    lines.push(line.join('\t'));
  });
  return lines.filter(l => l.replace(/\t/g, '').trim() !== '').join('\n');
}
function parseScoreItems(text, defAmount){
  const rows = parseGrid(text), items = [];
  const def = r1(defAmount == null ? 2 : defAmount);
  if(!rows.length) return items;
  let iN = 0, iS = 1, iR = 2, start = 0;
  const H = rows[0].map(x => String(x == null ? '' : x).trim());
  const findIdx = re => { for(let i = 0; i < H.length; i++) if(re.test(H[i])) return i; return -1; };
  const fN = findIdx(/姓名|学生|名字|成员|小组|组名|组别/);
  const fS = findIdx(/分值|分数|积分|得分|score/i);
  if(fN >= 0 && fS >= 0 && H.length >= 2){ iN = fN; iS = fS; iR = findIdx(/事由|理由|原因|说明|备注/); start = 1; }
  rows.slice(start).forEach(r => {
    const nm = String(r[iN] == null ? '' : r[iN]).trim();
    if(!nm) return;
    const sv = (iS >= 0 && r[iS] != null) ? String(r[iS]).trim() : '';
    let d = sv === '' ? def : parsePts(sv);
    if(!isFinite(d) || isNaN(d) || !d) d = def;
    const reason = (iR >= 0 && r[iR] != null) ? String(r[iR]).trim() : '';
    const s = data.students.filter(x => x.name === nm)[0];
    const g = data.groups.filter(x => !x.archived && (x.name === nm || x.name.replace(' · 独立小队','') === nm))[0];
    if(s) items.push({target:'student', id:s.sid, name:s.name, delta:r1(d), reason:reason, ok:true});
    else if(g) items.push({target:'group', id:g.id, name:g.name, delta:r1(d), reason:reason, ok:true});
    else items.push({target:'student', id:'', name:nm, delta:r1(d), reason:reason, ok:false});
  });
  return items;
}
function parseRosterItems(text){
  const rows = parseGrid(text), items = [];
  if(!rows.length) return items;
  let swap = false, start = 0;
  const h0 = String(rows[0][0] == null ? '' : rows[0][0]).trim();
  const h1 = String(rows[0][1] == null ? '' : rows[0][1]).trim();
  if(/姓名|学生|名字/.test(h0) && /小组|组名|组别/.test(h1)){ swap = true; start = 1; }
  else if(/小组|组名|组别/.test(h0) && /姓名|学生|名字/.test(h1)){ start = 1; }
  rows.slice(start).forEach(r => {
    let a = String(r[0] == null ? '' : r[0]).trim();
    let b = String(r[1] == null ? '' : r[1]).trim();
    if(swap){ const t = a; a = b; b = t; }
    if(!a) return;
    if(b) items.push({g:a, name:b}); else items.push({g:'', name:a});
  });
  return items;
}
function importModal(kind){
  imp = {kind: kind === 'roster' ? 'roster' : 'score', items:null, text:'', err:'',
    dims:{honor:true, personal:true}, amount:2, size:5};
  renderImportModal();
}
function impPreviewHTML(){
  if(imp.err) return '<div class="impact" style="margin-top:16px;color:var(--danger)">' + esc(imp.err) + '</div>';
  if(!imp.items) return '';
  if(imp.kind === 'score'){
    const okN = imp.items.filter(i => i.ok).length, badN = imp.items.length - okN;
    const rows = imp.items.filter((it, i) => i < 200).map(it => '<tr><td class="name">' + esc(it.name) + '</td><td>' +
      (it.ok ? (it.target === 'group' ? '<span class="tag t-gold">小组/小队</span>' : '<span class="tag t-blue">学生</span>')
             : '<span class="tag t-gray">—</span>') +
      '</td><td class="num" style="font-weight:800;color:' + (it.delta >= 0 ? 'var(--success)' : 'var(--danger)') + '">' +
      (it.delta > 0 ? '+' : '') + fmtPts(it.delta) + '</td><td>' + esc(it.reason || '（改用下方默认事由）') + '</td><td>' +
      (it.ok ? '<span class="good">已匹配</span>' : '<span class="bad">未找到</span>') + '</td></tr>').join('');
    return '<div style="margin-top:18px"><b>解析结果：共 ' + imp.items.length + ' 行，匹配成功 ' + okN + ' 行' +
      (badN ? '，<span class="bad">' + badN + ' 行没找到对应学生（会被跳过）</span>' : '') + '</b>' +
      '<div class="tbl-preview" style="margin-top:12px"><table class="table"><thead><tr><th>表格里的名字</th><th>识别为</th><th class="num">分值</th><th>事由</th><th>状态</th></tr></thead><tbody>' +
      rows + '</tbody></table></div></div>';
  }
  const gs = {};
  imp.items.forEach(i => { const k = i.g || '（不写小组 → 按每组人数自动分组）'; gs[k] = (gs[k] || 0) + 1; });
  return '<div style="margin-top:18px"><b>解析结果：' + imp.items.length + ' 名学生 · ' + Object.keys(gs).length + ' 个小组</b>' +
    '<div class="impact" style="margin-top:12px">' + Object.keys(gs).map(k => esc(k) + '：<b>' + gs[k] + '</b> 人').join('<br>') + '</div></div>';
}
function renderImportModal(){
  const isScore = imp.kind === 'score';
  const tabs = '<div class="qmode"><button class="' + (isScore ? 'on' : '') + '" data-act="impTab" data-v="score">上传表格批量加分</button>' +
    '<button class="' + (!isScore ? 'on' : '') + '" data-act="impTab" data-v="roster">上传花名册</button></div>';
  const dims = QK_DIMS.map(d => '<button class="qbtn sm' + (imp.dims[d[0]] ? ' on dim-' + d[0] : '') + '" data-act="impDim" data-k="' + d[0] + '">' +
    (imp.dims[d[0]] ? svg(I.check) : '') + d[1] + '</button>').join('');
  const opts = isScore
    ? '<div class="field" style="margin-top:16px"><label>写入哪几套积分（可多选，三套互相独立）</label>' +
      '<div style="display:flex;gap:10px;flex-wrap:wrap">' + dims + '</div></div>' +
      '<div class="field" style="margin-top:16px"><label>表格里没写分值时的默认分值（支持 1 位小数）</label>' +
      '<input id="impAmt" type="number" min="0.1" step="0.1" max="999" value="' + fmtPts(imp.amount) + '" style="width:130px;height:48px"></div>'
    : '<div class="field" style="margin-top:16px"><label>没写小组时，每组人数</label>' +
      '<input id="impSize" type="number" min="2" max="10" value="' + imp.size + '" style="width:130px;height:48px"></div>';
  openModal(isScore ? '上传表格批量加分' : '上传花名册',
    tabs +
    '<div class="impact">支持 <b>.xlsx / .csv / .tsv / .txt</b>；最省事的做法是在 Excel 里直接框选两列 ' +
    '（如「姓名、分值」或「小组、姓名」）按 Ctrl+C，然后点进下面的文本框按 Ctrl+V。<br>' +
    '导入前会先自动导出一份当前备份；导入的每一笔都带独立批次号，导入后可在「快速加分台」一键撤回。分值支持 1 位小数。</div>' +
    '<div class="drop" data-act="impPick" style="margin-top:16px">' + svg(I.upload) + ' 点击选择文件</div>' +
    '<input type="file" id="impFile" accept=".xlsx,.csv,.tsv,.txt" class="hidden">' +
    '<div class="field" style="margin-top:16px"><label>' + (isScore
      ? '加分明细（每行一条：姓名 ／ 姓名,分值 ／ 姓名,分值,事由；写小组名可以整组加分）'
      : '名单（每行一条：小组名,姓名；只写姓名则按每组人数自动分组）') + '</label>' +
      '<textarea id="impText" style="min-height:180px">' + esc(imp.text) + '</textarea></div>' +
    opts +
    '<div class="modal-foot"><button class="btn" data-act="impClear">清空</button>' +
      '<button class="btn" data-act="impParse">' + svg(I.search) + '解析预览</button>' +
      '<button class="btn btn-primary" data-act="impDo">' + (isScore ? '确认写入' : '替换名单') + '</button></div>' +
    impPreviewHTML(), 'lg');
}
async function handleImpFile(f){
  const nm = String(f.name || '').toLowerCase();
  try{
    imp.text = /\.xlsx$/.test(nm) ? await xlsxToTsv(f) : await f.text();
    imp.err = ''; imp.items = null;
    renderImportModal();
    toast('文件已读取，请核对内容后点「解析预览」');
  }catch(e){
    imp.err = (e && e.message === 'NO_INFLATE')
      ? '当前浏览器不能直接读 .xlsx。请在 Excel / WPS 里点「另存为 → CSV（逗号分隔）」再上传，或直接把表格内容复制粘贴到文本框。'
      : '这个文件没能读取（可能不是有效的 .xlsx / .csv）。请另存为 CSV 再试，或直接复制粘贴表格内容。';
    imp.items = null;
    renderImportModal();
  }
}
function parseImport(){
  const ta = $('#impText');
  if(ta) imp.text = ta.value;
  if(!imp.text.trim()){ imp.items = null; imp.err = '文本框还是空的：请先选择文件，或把 Excel 内容复制粘贴进来。'; renderImportModal(); return; }
  imp.err = '';
  imp.items = imp.kind === 'score' ? parseScoreItems(imp.text, imp.amount) : parseRosterItems(imp.text);
  if(!imp.items.length) imp.err = '没有解析到有效数据，请检查每行的格式。';
  renderImportModal();
}
async function doImportRoster(){
  const rows = imp.items;
  if(!rows || !rows.length){ toast('请先点「解析预览」', 'warn'); return; }
  const ok = await askConfirm('导入花名册',
    '<div class="impact">将用新名单（共 ' + rows.length + ' 人）<b>整体替换</b>当前 ' + data.students.length +
    ' 名学生与小组；已有的积分记录仍保留在存档中。<br>导入前会先自动导出一份当前备份。</div>', '替换名单');
  if(!ok) return;
  exportJSON();
  const size = Math.max(2, imp.size || 5);
  data.students = []; data.groups = [];
  const groupMap = {};
  let autoG = 0, autoCount = 0;
  rows.forEach((r, i) => {
    let gname = r.g;
    if(!gname){
      if(autoCount >= size || autoG === 0){ autoG += 1; autoCount = 0; }
      gname = '第' + autoG + '组'; autoCount += 1;
    }
    const isSolo = /个人|独立/.test(gname);
    let g = groupMap[gname];
    if(!g){
      g = {id:(isSolo ? 'D' : 'G') + uid().slice(-5), name:isSolo ? (r.name + ' · 独立小队') : gname,
        type:isSolo ? 'solo' : 'team', badge:BADGE_KEYS[Object.keys(groupMap).length % BADGE_KEYS.length],
        createdAt:Date.now(), archived:false};
      groupMap[gname] = g; data.groups.push(g);
    }
    data.students.push({sid:'S' + String(i + 1).padStart(2,'0'), name:r.name, groupId:g.id, createdAt:Date.now()});
  });
  await persistAll();
  closeModal();
  toast('花名册已替换为 ' + data.students.length + ' 人 · ' + data.groups.length + ' 组');
  render();
}
async function doImport(){
  if(READONLY){ toast('这是一份只读离线副本，不能修改数据', 'warn'); return; }
  if(!imp || !imp.items || !imp.items.length){ toast('请先点「解析预览」', 'warn'); return; }
  if(imp.kind === 'roster'){ await doImportRoster(); return; }
  const okItems = imp.items.filter(i => i.ok);
  if(!okItems.length){ toast('没有匹配到任何学生或小组，请检查名字是否和花名册一致', 'warn'); return; }
  const dims = Object.keys(imp.dims).filter(k => imp.dims[k]);
  if(!dims.length){ toast('请至少选择一套积分体系', 'warn'); return; }
  const rid = activeRound() ? activeRound().id : '';
  const ts = Date.now(), batch = uid();
  const deltas = okItems.map(i => i.delta);
  const mixed = deltas.some(d => d !== deltas[0]);
  const sids = [];
  let n = 0;
  okItems.forEach(it => {
    dims.forEach(dim => {
      const mk = o => { const r = Object.assign({id:uid(), ts:ts, kind:'score', dim:dim, delta:r1(it.delta),
        reason:it.reason || '表格批量导入', batch:batch, operator:'teacher', src:'import'}, o);
        r.roundId = (r.dim === 'personal' || r.dim === 'cycle') ? rid : '';
        data.records.push(r); queuePut('records', r); n += 1; };
      if(it.target === 'group'){
        const g = grp(it.id); if(!g) return;
        members(g.id).forEach(m => mk({sid:m.sid, gid:g.id}));
      }else{
        const s = stud(it.id); if(!s) return;
        mk({sid:s.sid, gid:s.groupId || null});
        if(sids.indexOf(s.sid) < 0) sids.push(s.sid);
      }
    });
  });
  if(!n){ toast('没有写入任何记录', 'warn'); return; }
  markQkLast({batch:batch, ts:ts, delta:mixed ? null : r1(deltas[0]), dims:dims, reason:'表格批量导入', n:n},
    '表格导入 ' + okItems.length + ' 条');
  closeModal();
  if(currentView !== 'quick') switchView('quick'); else render();
  setTimeout(() => sids.forEach(sid => refreshQCard(sid)), 30);
  toast('已按表格写入 ' + n + ' 条积分记录（' + okItems.length + ' 行）；如需反悔可点「撤回这一次」', 'gold');
}
function avatarModal(){
  const rows = data.students.map(s => '<tr><td style="width:60px">' +
    (s.avatar ? '<img class="avatar" src="' + s.avatar + '" alt="">'
              : '<span class="avatar" style="display:inline-block"></span>') + '</td>' +
    '<td class="name">' + esc(s.name) + '</td><td>' + esc(groupName(s.sid)) + '</td>' +
    '<td style="text-align:right;white-space:nowrap"><button class="btn btn-sm" data-act="avPick" data-sid="' + s.sid + '">' +
    (s.avatar ? '更换' : '上传') + '</button>' +
    (s.avatar ? ' <button class="btn btn-sm btn-danger" data-act="avDel" data-sid="' + s.sid + '">移除</button>' : '') +
    '</td></tr>').join('');
  openModal('学生头像（可选）',
    '<div class="impact">图片会压缩到 120 像素后<b>只保存在这台电脑的浏览器里</b>，不会上传到任何服务器。' +
    '是否使用学生照片请遵循学校与家长的要求；不上传也不影响任何功能。<br>' +
    '<b>关于图片识别：</b>离线环境不会自动识别图片里的文字，所以花名册 / 成绩截图请改用「上传表格」，' +
    '或直接在 Excel 里框选复制、粘贴到导入框。</div>' +
    '<input type="file" id="avFile" accept="image/*" class="hidden">' +
    '<div class="tbl-preview" style="margin-top:16px"><table class="table"><thead><tr><th>头像</th><th>姓名</th><th>所在小组</th><th></th></tr></thead><tbody>' +
    rows + '</tbody></table></div>' +
    '<div class="modal-foot"><button class="btn btn-primary" data-act="closeModal">完成</button></div>', 'lg');
}

/* ═══════════════ 导出 / 导入 / 只读副本 ═══════════════ */
function exportRecordsCSV(){
  const rows = filteredRecords().map(r => {
    const who = r.sid ? ((stud(r.sid) || {}).name || '') : (r.gid ? ((grp(r.gid) || {}).name || '') : '');
    const rn = r.roundId ? ((data.rounds.find(x => x.id === r.roundId) || {}).name || '') : '';
    return [fmtTime(r.ts), r.kind === 'score' ? '加减分' : r.kind === 'redeem' ? '商品兑换' : '转盘抽奖',
      who, r.kind === 'score' ? dimName(r.dim) : '累计消耗', fmtPts(r.delta), r.reason, rn];
  });
  csvDownload('魔法奖励学院-存档记录-' + new Date().toISOString().slice(0,10) + '.csv',
    ['时间','类型','对象','积分体系','分值','事由','轮次'], rows);
  toast('已导出 ' + rows.length + ' 条存档记录');
}
function exportStatsCSV(){
  const lines = [];
  lines.push('【按小组 / 小队统计】');
  lines.push(['小组 / 小队','类型','人数','本轮小组分','累计小组分','金币合计','抽奖次数','兑换次数'].join(','));
  data.groups.forEach(g => {
    const ms = members(g.id);
    const allRoundPts = data.rounds.reduce((a,r) => {
      if(r.status === 'active') return a + cyclePts(g.id, r.id);
      const snap = (r.snapshot || []).find(x => x.gid === g.id);
      return a + (snap ? r1(snap.pts) : 0);
    }, 0);
    lines.push([g.name, typeName(g.type) + (g.archived ? '(已解散)' : ''), ms.length, fmtPts(cyclePts(g.id)), fmtPts(allRoundPts),
      fmtPts(sum(ms, m => honorOf(m.sid))),
      data.draws.filter(d => d.gid === g.id).length,
      data.redeems.filter(x => ms.some(m => m.sid === x.sid)).length].join(','));
  });
  lines.push('');
  lines.push('【按学生统计】');
  lines.push(['学号','姓名','所在小组','本轮个人分','金币余额','金币累计获得','个人分累计','兑换次数','参与中奖','提交愿望','心愿被抽中','心愿已兑现'].join(','));
  data.students.forEach(s => {
    const myWish = data.wishes.filter(x => x.sid === s.sid);
    lines.push(['"' + s.sid + '"', s.name, groupName(s.sid), fmtPts(cycleOfStudent(s.sid)), fmtPts(honorOf(s.sid)), fmtPts(honorEarned(s.sid)),
      fmtPts(personalOf(s.sid)), data.redeems.filter(x => x.sid === s.sid).length,
      data.draws.filter(d => members(d.gid).some(m => m.sid === s.sid)).length,
      myWish.length, myWish.filter(x => x.drawn).length, myWish.filter(x => x.status === 'done').length].join(','));
  });
  lines.push('');
  lines.push('【愿望池明细】');
  lines.push(['提交时间','学生','愿望内容','状态','被抽中','抽中时间','兑现时间','抽中轮次'].join(','));
  const wstate = w => w.status === 'done' ? '已兑现' : w.status === 'doing' ? '兑现中' : '待兑现';
  data.wishes.slice().sort((a,b) => a.ts - b.ts).forEach(w => {
    const rn = w.drawnRoundId ? ((data.rounds.find(x => x.id === w.drawnRoundId) || {}).name || '') : '';
    lines.push([fmtTime(w.ts), (stud(w.sid) || {}).name || '—',
      '"' + String(w.text).replace(/"/g, '""') + '"', wstate(w),
      w.drawn ? '是' : '否', w.drawnAt ? fmtTime(w.drawnAt) : '', w.doneAt ? fmtTime(w.doneAt) : '', rn].join(','));
  });
  lines.push('');
  lines.push('【心愿抽取记录】');
  lines.push(['抽中时间','学生','愿望内容','抽中轮次','当前状态'].join(','));
  const dw = data.wishes.filter(w => w.drawnAt).sort((a,b) => a.drawnAt - b.drawnAt);
  if(dw.length){
    dw.forEach(w => {
      const rn = w.drawnRoundId ? ((data.rounds.find(x => x.id === w.drawnRoundId) || {}).name || '') : '';
      lines.push([fmtTime(w.drawnAt), (stud(w.sid) || {}).name || '—',
        '"' + String(w.text).replace(/"/g, '""') + '"', rn, wstate(w)].join(','));
    });
  }else{
    lines.push('暂无抽取记录');
  }
  download('魔法奖励学院-期末统计-' + new Date().toISOString().slice(0,10) + '.csv', lines.join('\r\n'), 'text/csv;charset=utf-8');
  toast('已导出期末统计');
}
function exportJSON(){
  const out = {workbenchId:WORKBENCH_ID, dbVersion:DB_VERSION, exportedAt:new Date().toISOString(),
    note:'班级魔法奖励学院积分工作台完整备份', tables:{}};
  STORES.forEach(s => out.tables[s] = data[s]);
  download(WORKBENCH_ID + '-备份-' + new Date().toISOString().slice(0,10) + '.json',
    JSON.stringify(out, null, 2), 'application/json');
  toast('已导出完整备份文件');
}
function importJSONFile(file){
  const fr = new FileReader();
  fr.onload = async () => {
    try{
      const obj = JSON.parse(fr.result);
      const tables = obj.tables || obj;
      const ok = await askConfirm('导入备份',
        '<div class="impact">将用备份文件覆盖当前工作台的全部数据（学生、小组、积分记录、商城、转盘、愿望）。<br>' +
        '导入前会先自动导出一份当前数据的备份文件，万一不对可以用它回滚。</div>', '覆盖并导入');
      if(!ok) return;
      exportJSON();
      STORES.forEach(s => { if(Array.isArray(tables[s])) data[s] = tables[s]; });
      await persistAll();
      setStatus('saved'); render();
      toast('备份已导入');
    }catch(e){ toast('文件格式不正确，未做任何修改', 'err'); }
  };
  fr.readAsText(file);
}
async function readonlyCopy(){
  const seed = {};
  STORES.forEach(s => seed[s] = data[s]);
  const json = JSON.stringify(seed).replace(/</g, '\\u003c');
  let html = document.documentElement.outerHTML;
  /* 样式与脚本已拆成 style.css / script.js：导出「单文件」副本时要把它们内联回去。
     打包后的单文件版本（build.py 生成）本身就是内联的，不会走这一步。 */
  if(document.querySelector('script[src="script.js"]')){
    try{
      const [css, js] = await Promise.all(['style.css', 'script.js'].map(async u => {
        const r = await fetch(u);
        if(!r.ok) throw new Error(u);
        return r.text();
      }));
      html = html
        .replace('<link rel="stylesheet" href="style.css">', () => '<style>\n' + css + '</style>')
        .replace('<script src="script.js"><\/script>', () => '<script>\n' + js + '<\/script>');
    }catch(e){
      toast('无法读取 style.css / script.js（直接双击打开时浏览器会拦截）。请用 build.py 生成的单文件版本导出，或通过本地服务器打开', 'err');
      return;
    }
  }
  /* 必须注入到 <head> 里：业务脚本在 <body> 末尾同步执行，种子晚于它就等于没生效。
     用「行首标签」锚定，避免误伤脚本源码里出现的同名标签字符串。 */
  const inject = '<script id="readonlySeed">window.__SEED__ = ' + json +
    '; window.__READONLY__ = true;<\/script>';
  if(/\r?\n<\/head>/.test(html)) html = html.replace(/\r?\n<\/head>/, '\n' + inject + '\n</head>');
  else if(/<\/body>\s*<\/html>\s*$/.test(html)) html = html.replace(/<\/body>\s*<\/html>\s*$/, inject + '</body></html>');
  else html = html.replace(/\r?\n<\/body>/, '\n' + inject + '\n</body>');
  download('魔法奖励学院-只读副本-' + new Date().toISOString().slice(0,10) + '.html', html, 'text/html;charset=utf-8');
  toast('已生成只读离线副本，发给同事只能查看、不能修改');
}
function rosterModal(){
  openModal('重新粘贴名单',
    '<div class="impact">格式：每行 <b>小组名 + 逗号（或制表符）+ 姓名</b>；也可以每行只写姓名，系统会按「每组人数」自动分组。' +
    '小组名里含「个人 / 独立」的会自动建成独立小队。<br>例：<br>第1组,钟佳雯<br>个人战,邵恩泽</div>' +
    '<div class="field" style="margin-top:18px"><label>名单文本</label><textarea id="rosterText" style="min-height:200px" placeholder="第1组,张三&#10;第1组,李四&#10;个人战,王五"></textarea></div>' +
    '<div class="field" style="margin-top:14px"><label>未标注小组时，每组人数</label><input id="rosterSize" type="number" min="2" max="10" value="5"></div>' +
    '<div class="modal-foot"><button class="btn" data-act="closeModal">取消</button>' +
      '<button class="btn btn-primary" data-act="doRoster">替换名单</button></div>');
}
async function doRoster(){
  const txt = ($('#rosterText') || {}).value || '';
  const size = Math.max(2, parseInt(($('#rosterSize') || {}).value || '5', 10));
  const lines = txt.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  if(!lines.length){ toast('名单是空的', 'warn'); return; }
  const rows = lines.map(l => {
    const parts = l.split(/[\t,，;；]+/).map(x => x.trim()).filter(Boolean);
    return parts.length >= 2 ? {g:parts[0], name:parts[1]} : {g:'', name:parts[0]};
  });
  const ok = await askConfirm('替换名单',
    '<div class="impact">将用新名单（共 ' + rows.length + ' 人）<b>整体替换</b>当前 ' + data.students.length + ' 名学生与小组；' +
    '已有的积分记录仍保留在存档中。<br>导入前会先自动导出一份当前备份。</div>', '替换');
  if(!ok) return;
  exportJSON();
  data.students = []; data.groups = [];
  const groupMap = {};
  let autoG = 0, autoCount = 0;
  rows.forEach((r, i) => {
    let gname = r.g;
    if(!gname){
      if(autoCount >= size || autoG === 0){ autoG += 1; autoCount = 0; }
      gname = '第' + autoG + '组'; autoCount += 1;
    }
    const isSolo = /个人|独立/.test(gname);
    let g = groupMap[gname];
    if(!g){
      g = {id:(isSolo ? 'D' : 'G') + uid().slice(-5), name:isSolo ? (r.name + ' · 独立小队') : gname,
        type:isSolo ? 'solo' : 'team', badge:BADGE_KEYS[Object.keys(groupMap).length % BADGE_KEYS.length],
        createdAt:Date.now(), archived:false};
      groupMap[gname] = g; data.groups.push(g);
    }
    data.students.push({sid:'S' + String(i + 1).padStart(2,'0'), name:r.name, groupId:g.id, createdAt:Date.now()});
  });
  await persistAll();
  toast('名单已替换为 ' + data.students.length + ' 人');
  closeModal(); render();
}
async function wipeAll(){
  const ok = await askConfirm('清空全部数据',
    '<div class="impact" style="color:var(--danger)"><b>此操作不可撤销。</b><br>' +
    '将删除全部学生、小组、积分记录、商城商品、转盘奖项、愿望与轮次存档。<br>' +
    '建议先点「导出完整备份」留一份文件。清空后页面会恢复为初始空状态。</div>', '确认清空');
  if(!ok) return;
  exportJSON();
  try{
    await apiJSON('/api/replace', {method:'POST', body:JSON.stringify({tables:{
      students:[],groups:[],records:[],shop:[],redeems:[],prizes:[],draws:[],wishes:[],rounds:[],meta:[]
    }})});
    location.reload();
  }catch(e){
    toast('服务器未连接，未清空数据', 'err');
  }
}

/* ═══════════════ 事件委托 ═══════════════ */
document.addEventListener('click', e => {
  const el = e.target.closest('[data-act]');
  if(!el) return;
  const act = el.dataset.act, d = el.dataset;
  /* 卡片内的「填分」区与工具条是独立控件：点它们绝不能冒泡成「点卡片＝记一次分」。
     之前只靠工具条按钮自己的 stopPropagation 兜着，填分区漏了，会误加分。 */
  if(act === 'qhit' && e.target.closest('.qfill, .qcard-tools')) return;
  switch(act){
    case 'closeModal': closeModal(); break;
    case 'fyes': answerConfirm(true); break;
    case 'fno': answerConfirm(false); break;
    case 'go': if(d.tab) rankTab = d.tab; switchView(d.view); break;
    case 'go-groups': switchView('groups'); break;

    /* 加减分 */
    case 'openScore': openScoreModal(d.tt, d.tid, parseInt(d.sign, 10)); break;
    case 'sign': sc.sign = parseInt(d.v, 10); sc.reason = ''; renderScoreModal(); break;
    case 'dim': sc.dims[d.k] = !sc.dims[d.k]; renderScoreModal(); break;
    case 'amount': sc.amount = parsePts(d.v) || 1; renderScoreModal(); break;
    case 'reason': sc.reason = (sc.reason === d.v ? '' : d.v); renderScoreModal(); break;
    case 'doScore': applyScore(); break;
    case 'stuDetail': studentDetail(d.sid); break;
    /* 手动设定分数 / 清零 */
    case 'setScore': openSetScore(d.sid); break;
    case 'ssSave': saveSetScore(); break;
    case 'ssZero':
      ['personal','honor'].forEach(k => {
        ss.vals[k] = 0;
        const el = document.querySelector('[data-ssv="' + k + '"]'); if(el) el.value = 0;
      });
      renderSetScore(); break;
    case 'zeroStu': zeroStudent(d.sid); break;
    case 'zeroAll': zeroAllStudents(); break;
    case 'zeroGroup': zeroGroup(d.gid); break;
    case 'saveGrid': saveGrid(); break;
    case 'gridReset': gridReset(); break;

    /* 快速加分台 */
    case 'qhit': qHit(d.sid); break;
    case 'qfillgo': fillScore(d.sid); break;
    case 'qfilldim': cycleFillDim(); break;
    case 'qfillzero': fillAllZero(); break;
    case 'qdim': qk.dims[d.k] = !qk.dims[d.k]; render(); break;
    case 'qamt': qk.amount = r1(parsePts(d.v) || 1); qk.sign = 1; render(); break;
    case 'qamtstep': {
      const v = r1((qk.amount || 1) + (parsePts(d.v) || 0));
      qk.amount = Math.max(0.1, Math.min(999, v));
      const inp = document.getElementById('qAmt'); if(inp) inp.value = fmtPts(qk.amount);
      $$('.quick-bar .qbtn.sm[data-act="qamt"]').forEach(b => b.classList.toggle('on',
        parsePts(b.dataset.v) === qk.amount));
      syncQDock(); break;
    }
    case 'qsenior': qk.senior = !qk.senior; render(); break;
    case 'qsign': {
      const v = parseInt(d.v, 10);
      if(v !== qk.sign){ qk.sign = v; qk.reason = ''; }
      render(); break;
    }
    case 'qreason': qk.reason = (qk.reason === d.v ? '' : d.v); render(); break;
    case 'qmode': {
      qk.multi = d.v === '1';
      qk.picked = qk.multi ? qk.picked : [];
      if(!qk.multi) syncQDock();
      render(); break;
    }
    case 'qgroup': qGroup(d.gid); break;
    case 'qfilter': qk.group = d.g; render(); break;
    case 'qall': qk.group = 'all'; render(); break;
    case 'qclear': qk.picked = []; syncQDock(); $$('#qGrid .qcard.picked').forEach(c => { c.classList.remove('picked'); const pk = c.querySelector('.qpick'); if(pk){ pk.classList.remove('on'); pk.innerHTML = ''; } }); break;
    case 'qreset':
      qk.dims = {personal:true, honor:true}; qk.sign = 1; qk.amount = 2; qk.reason = '';
      qk.multi = false; qk.picked = []; qk.group = 'all'; qk.kw = ''; qk.senior = false;
      qk.fillDim = 'personal';
      toast('已恢复默认计分设置'); render(); break;
    case 'qcommit': {
      if(!qk.picked.length){ toast('还没有选中学生', 'warn'); break; }
      const sids = qk.picked.slice();
      const names = sids.map(sid => (stud(sid) || {}).name).filter(Boolean);
      const r = quickAdd(sids, []);
      if(!r) break;
      qk.picked = [];
      sids.forEach((sid, i) => setTimeout(() => { qFly(sid, r.delta); refreshQCard(sid); }, i * 45));
      $$('#qGrid .qcard.picked').forEach(c => { c.classList.remove('picked'); const pk = c.querySelector('.qpick'); if(pk){ pk.classList.remove('on'); pk.innerHTML = ''; } });
      markQkLast(r, names.length > 4 ? names.slice(0,4).join('、') + ' 等 ' + names.length + ' 人' : names.join('、'));
      refreshQUndo(); syncQDock();
      toast('已给 ' + names.length + ' 名学生各' + (r.delta > 0 ? '加 ' : '减 ') + fmtPts(Math.abs(r.delta)) + ' 分',
        r.delta > 0 ? 'gold' : '');
      break;
    }
    case 'qundo': {
      if(!qk.last) break;
      const n = undoBatch(qk.last.batch);
      if(!n){ qk.last = null; refreshQUndo(); break; }
      qk.last = null;
      data.students.forEach(s => refreshQCard(s.sid));
      refreshQUndo();
      toast('已撤回 ' + n + ' 条记录（原记录保留，另写入冲正记录）');
      break;
    }
    case 'importScore': importModal('score'); break;
    case 'shotOpen': openShotModal(); break;
    case 'shotCamera': shotPickFile(true); break;
    case 'shotPick': shotPickFile(false); break;
    case 'shotRun': shotRun(); break;
    case 'shotGotoText': {
      if(!shot) shot = {dataUrl:'', text:'', items:null, busy:false, note:'', dims:{honor:true, personal:false}, amount:2, sign:1, tab:'text'};
      shot.tab = 'text';
      renderShotModal();
      setTimeout(() => { const t = document.getElementById('shotText'); if(t) t.focus(); }, 120);
      break;
    }
    case 'shotLoadMyRoster': {
      if(!shot) return;
      shot.text = data.students.map(s => s.name + ' ').join('\n');
      if(shot.dims.honor === false && shot.dims.personal === false) shot.dims.honor = true;
      const t = document.getElementById('shotText'); if(t) t.value = shot.text;
      toast('已载入全班 ' + data.students.length + ' 人，对着照片把分值填在每个名字后面');
      break;
    }
    case 'shotAddRow': shotAppendRow(); break;
    case 'shotClear': shot = null; openShotModal(); break;
    case 'shotDim': shot.dims[d.k] = !shot.dims[d.k]; renderShotModal(); break;
    case 'shotUseCand': {
      const it = shot.items[parseInt(d.i, 10)]; if(!it) break;
      const s = stud(d.sid); if(!s) break;
      it.id = s.sid; it.name = s.name; it.ok = true; it.hit = 'manual'; it.cands = [];
      renderShotModal(); toast('已选为「' + s.name + '」'); break;
    }
    case 'shotDropBad': {
      const keep = shot.items.filter(i => i.ok && i.id);
      const drop = shot.items.length - keep.length;
      shot.items = keep; renderShotModal();
      toast(drop ? '已删掉 ' + drop + ' 行未匹配的' : '没有需要删除的行');
      break;
    }
    case 'shotAsText': {
      const t = shot.items.map(i => (i.name || i.raw || '') + ' ' + (i.delta == null ? '' : fmtPts(i.delta)) +
        (i.reason ? ' ' + i.reason : '')).filter(x => x.trim()).join('\n');
      shot.text = t; shot.items = null; renderShotModal();
      toast('已转成文本，可继续手动修改后点「解析预览」');
      break;
    }
    case 'shotParse': {
      const ta = $('#shotText');
      if(ta) shot.text = ta.value;
      shot.items = shotItemsFromText(shot.text);
      if(!shot.items.length) toast('没解析到有效数据，请检查每行格式', 'warn');
      else {
        const okN = shot.items.filter(i => i.ok).length;
        toast('解析出 ' + shot.items.length + ' 行，已匹配 ' + okN + ' 行，请核对', 'gold');
      }
      renderShotModal(); break;
    }
    case 'shotCommit': shotCommit(); break;
    case 'shotTab': {
      shot.tab = d.v === 'text' ? 'text' : 'photo';
      if(d.v === 'text' && shot.items){
        shot.text = shot.items.map(i => (i.name || i.raw || '') + ' ' + (i.delta == null ? '' : fmtPts(i.delta)) +
          (i.reason ? ' ' + i.reason : '')).filter(x => x.trim()).join('\n');
        shot.items = null;
      }else if(d.v === 'photo' && !shot.items){
        shot.items = null;
      }
      renderShotModal(); break;
    }
    case 'importRoster': importModal('roster'); break;
    case 'avatar': avatarModal(); break;
    case 'impTab': imp.kind = d.v; imp.items = null; imp.err = ''; renderImportModal(); break;
    case 'impDim': imp.dims[d.k] = !imp.dims[d.k]; renderImportModal(); break;
    case 'impPick': $('#impFile').click(); break;
    case 'impParse': parseImport(); break;
    case 'impClear': { const t = $('#impText'); if(t) t.value = ''; imp.items = null; imp.err = ''; renderImportModal(); break; }
    case 'impDo': doImport(); break;
    case 'avPick': avTarget = d.sid; $('#avFile').click(); break;
    case 'avDel': {
      const s = stud(d.sid); if(!s) break;
      delete s.avatar; upsert('students', s, 'sid');
      toast('已移除 ' + s.name + ' 的头像'); render(); break;
    }

    /* 小组 */
    case 'newGroup': newGroupModal(); break;
    case 'badgeOpt': modalBadge = d.k;
      $$('#ngBadges .badge-opt').forEach(x => x.classList.toggle('on', x.dataset.k === modalBadge)); break;
    case 'doNewGroup': {
      const nm = (($('#ngName') || {}).value || '').trim();
      if(!nm){ toast('请填写小组名称', 'warn'); break; }
      const g = {id:'G' + uid().slice(-5), name:nm, type:'team', badge:modalBadge, createdAt:Date.now(), archived:false};
      data.groups.push(g); queuePut('groups', g);
      toast('已创建「' + nm + '」'); closeModal(); render(); break;
    }
    case 'pickBadge': badgeModal(d.gid); break;
    case 'setBadge': {
      const g = grp(d.gid); if(g){ g.badge = d.k; upsert('groups', g); toast('徽章已更换'); }
      closeModal(); render(); break;
    }
    case 'dissolve': {
      const g = grp(d.gid); if(!g) break;
      askConfirm('解散「' + esc(g.name) + '」',
        '<div class="impact">组内 ' + members(g.id).length + ' 名学生会变为「未分组」，可再分配到其他小组。<br>' +
        '该组已产生的小组层面 PK 积分会保留在存档中，但不再计入任何小组排名。</div>', '确认解散').then(ok => {
        if(!ok) return;
        members(g.id).forEach(s => { s.groupId = null; upsert('students', s, 'sid'); });
        g.archived = true; upsert('groups', g);
        toast('已解散「' + g.name + '」'); render();
      });
      break;
    }
    case 'moveMember': moveMemberModal(d.sid); break;
    case 'toTeam': {
      const g = grp(d.gid); if(!g) break;
      g.type = 'team'; g.name = g.name.replace(' · 独立小队', '');
      upsert('groups', g); toast('已转为多人小组'); render(); break;
    }
    case 'autoGroup': autoGroupModal(); break;
    case 'doAutoGroup': doAutoGroup(); break;
    case 'loadRoster': rosterModal(); break;
    case 'doRoster': doRoster(); break;

    /* 排行榜 */
    case 'rankTab': rankTab = d.tab; render(); break;
    case 'resetRound': resetRound(); break;
    case 'delRound': deleteRound(el.dataset.id); break;

    /* 商城 */
    case 'newItem': itemModal(''); break;
    case 'editItem': itemModal(d.id); break;
    case 'saveItem': {
      const nm = (($('#itName') || {}).value || '').trim();
      if(!nm){ toast('请填写商品名称', 'warn'); break; }
      const cost = Math.max(0.1, parsePts(($('#itCost') || {}).value) || 1);
      const stock = parseInt(($('#itStock') || {}).value || '-1', 10);
      const desc = (($('#itDesc') || {}).value || '').trim();
      if(editingItemId){
        const it = data.shop.find(x => x.id === editingItemId);
        Object.assign(it, {name:nm, cost:r1(cost), stock:stock, desc:desc, img:itemImg});
        upsert('shop', it);
      }else{
        const it = {id:uid(), name:nm, cost:r1(cost), stock:stock, desc:desc, img:itemImg, enabled:true};
        data.shop.push(it); queuePut('shop', it);
      }
      toast('商品已保存'); closeModal(); render(); break;
    }
    case 'delItem': {
      const it = data.shop.find(x => x.id === d.id); if(!it) break;
      askConfirm('删除商品', '<div class="impact">将删除「' + esc(it.name) + '」，已产生的兑换记录仍会保留在存档中。</div>', '删除').then(ok => {
        if(!ok) return;
        dropEntity('shop', d.id); toast('已删除'); render();
      });
      break;
    }
    case 'redeem': redeemModal(d.id); break;
    case 'doRedeem': {
      const sel = document.querySelector('#modalBody [data-act="redeemStu"]');
      doRedeem(d.id, mode === 'student' ? currentStudentId : (sel ? sel.value : ''));
      break;
    }
    case 'given': {
      const rd = data.redeems.find(x => x.id === d.id); if(!rd) break;
      rd.status = 'given'; upsert('redeems', rd);
      toast('已标记为已发放'); render(); break;
    }

    /* 转盘 */
    case 'newPrize': prizeModal(''); break;
    case 'editPrize': prizeModal(d.id); break;
    case 'savePrize': {
      const nm = (($('#pzName') || {}).value || '').trim();
      if(!nm){ toast('请填写奖项名称', 'warn'); break; }
      const cost = Math.max(0, parsePts(($('#pzCost') || {}).value) || 0);
      const honor = Math.max(0, parsePts(($('#pzHonor') || {}).value) || 0);
      const scope = ($('#pzScope') || {}).value || 'all';
      if(editingPrizeId){
        const p = data.prizes.find(x => x.id === editingPrizeId);
        Object.assign(p, {name:nm, cost:r1(cost), honor:r1(honor), scope:scope});
        upsert('prizes', p);
      }else{
        const p = {id:uid(), name:nm, cost:r1(cost), honor:r1(honor), scope:scope, enabled:true};
        data.prizes.push(p); queuePut('prizes', p);
      }
      toast('奖项已保存'); closeModal(); render(); break;
    }
    case 'delPrize': {
      const p = data.prizes.find(x => x.id === d.id); if(!p) break;
      askConfirm('删除奖项', '<div class="impact">将删除奖项「' + esc(p.name) + '」，历史抽奖记录仍保留在存档中。</div>', '删除').then(ok => {
        if(!ok) return;
        dropEntity('prizes', d.id); toast('已删除'); render();
      });
      break;
    }
    case 'spin': spinWheel(); break;

    /* 许愿池 */
    case 'newWish': newWishModal(); break;
    case 'saveWish': {
      const sid = ($('#wStu') || {}).value, text = (($('#wText') || {}).value || '').trim();
      if(!sid || !text){ toast('请选择学生并填写愿望', 'warn'); break; }
      const w = {id:uid(), ts:Date.now(), sid:sid, text:text, status:'new', reply:'', doneAt:null, source:'teacher'};
      data.wishes.push(w); queuePut('wishes', w);
      toast('愿望已录入'); closeModal(); render(); break;
    }
    case 'submitWish': submitWish(); break;
    case 'drawWish': drawWish(); break;
    case 'wishUndraw': {
      const w = data.wishes.find(x => x.id === d.id); if(!w) break;
      w.drawn = false; w.drawnAt = null; w.drawnRoundId = null;
      upsert('wishes', w); toast('已放回许愿池，可重新抽取'); closeModal(); render(); break;
    }
    case 'wishUndrawAll': undrawAll(); break;
    case 'wishDoing': {
      const w = data.wishes.find(x => x.id === d.id); if(!w) break;
      w.status = 'doing'; upsert('wishes', w); toast('已标记兑现中'); closeModal(); render(); break;
    }
    case 'wishDone': {
      const w = data.wishes.find(x => x.id === d.id); if(!w) break;
      w.status = 'done'; w.doneAt = Date.now(); upsert('wishes', w);
      toast('愿望已兑现' + (w.drawn ? '，本轮心愿完成' : ''), 'gold'); closeModal(); render(); break;
    }
    case 'wishReply': wishReplyModal(d.id); break;
    case 'saveReply': {
      const w = data.wishes.find(x => x.id === d.id); if(!w) break;
      w.reply = ($('#wReply') || {}).value || '';
      upsert('wishes', w); toast('回复已保存'); closeModal(); render(); break;
    }

    /* 存档 */
    case 'moreRec': recLimit += 60; render(); break;
    case 'clearFlt': filters.kind = 'all'; filters.roundId = 'all'; filters.sid = 'all'; filters.from = ''; filters.to = ''; recLimit = 60; render(); break;
    case 'reverse': reverseRecord(d.id); break;
    case 'expRecords': exportRecordsCSV(); break;
    case 'expStats': exportStatsCSV(); break;

    /* 设置 */
    case 'changePassword': openPasswordChange(); break;
    case 'saveSet': {
      const st = settings();
      st.className = (($('#setClass') || {}).value || '').trim() || st.className;
      st.termName = (($('#setTerm') || {}).value || '').trim() || st.termName;
      st.cycleWeeks = parseInt(($('#setWeeks') || {}).value || '2', 10);
      upsert('meta', st);
      toast('设置已保存'); render(); break;
    }
    case 'addReason': {
      const st = settings();
      const isPlus = d.k === 'plusReasons';
      const input = isPlus ? $('#newPlus') : $('#newMinus');
      const v = ((input || {}).value || '').trim();
      if(!v){ toast('请输入理由文字', 'warn'); break; }
      st[d.k].push(v); upsert('meta', st); toast('已添加'); render(); break;
    }
    case 'delReason': {
      const st = settings();
      st[d.k].splice(parseInt(d.i, 10), 1); upsert('meta', st); render(); break;
    }
    case 'exportAll': exportJSON(); break;
    case 'importAll': $('#importFile').click(); break;
    case 'readonlyCopy': readonlyCopy(); break;
    case 'wipe': wipeAll(); break;
  }
});
document.addEventListener('change', e => {
  const raw = e.target;
  if(raw && raw.id === 'impFile'){
    const f = raw.files && raw.files[0];
    raw.value = '';
    if(f) handleImpFile(f);
    return;
  }
  if(raw && raw.id === 'avFile'){
    const f = raw.files && raw.files[0];
    raw.value = '';
    if(!f) return;
    const sid = avTarget;
    readImage(f, dataUrl => {
      const s = stud(sid); if(!s) return;
      s.avatar = dataUrl; upsert('students', s, 'sid');
      toast('已保存 ' + s.name + ' 的头像');
      avatarModal(); render();
    }, 120);
    return;
  }
  if(raw && (raw.id === 'shotCam' || raw.id === 'shotFile')){
    const f = raw.files && raw.files[0];
    raw.value = '';
    if(f) shotOnFile(f);
    return;
  }
  const el = e.target.closest('[data-act]');
  if(!el) return;
  const act = el.dataset.act, d = el.dataset;
  if(act === 'scoreTarget'){
    const parts = el.value.split(':');
    sc.tt = parts[0]; sc.tid = parts[1];
    renderScoreModal();
  }else if(act === 'addMember'){
    if(!el.value) return;
    const g = grp(d.gid), s = stud(el.value);
    if(!g || !s) return;
    if(g.type === 'solo' && members(g.id).length >= 1){ toast('独立小队只能有 1 名成员，请选择多人小组', 'warn'); el.value = ''; return; }
    s.groupId = g.id; upsert('students', s, 'sid');
    toast(s.name + ' 已调入 ' + g.name + '，积分跟随学生迁移');
    render();
  }else if(act === 'doMove'){
    doMove(d.sid, el.value);
  }else if(act === 'flt'){
    filters[d.k] = el.value; recLimit = 60; render();
  }else if(act === 'pickStu'){
    currentStudentId = el.value;
    try{ localStorage.setItem('twb:' + WORKBENCH_ID + ':studentId', currentStudentId); }catch(err){}
    render();
  }else if(act === 'pickRound'){
    rankRoundId = el.value; render();
  }else if(act === 'renameGroup'){
    const g = grp(d.gid), v = (el.value || '').trim();
    if(!g) return;
    if(!v){ el.value = g.name; toast('组名不能为空', 'warn'); return; }
    if(v !== g.name){ g.name = v; upsert('groups', g); toast('组名已更新为「' + v + '」'); render(); }
  }else if(act === 'pickImg'){
    const f = el.files && el.files[0];
    if(!f) return;
    readImage(f, dataUrl => {
      itemImg = dataUrl;
      const box = $('#itImgBox');
      if(box) box.innerHTML = '<img src="' + dataUrl + '">';
      toast('图片已读取，保存后生效');
    });
  }
});
document.addEventListener('input', e => {
  const el = e.target;
  if(el.id === 'stuSearch'){
    const kw = el.value.trim().toLowerCase();
    let shown = 0;
    $$('#stuGrid .stu-card').forEach(c => {
      const hit = !kw || (c.dataset.name || '').toLowerCase().indexOf(kw) >= 0 || (c.dataset.grp || '').toLowerCase().indexOf(kw) >= 0;
      c.classList.toggle('hidden', !hit);
      if(hit) shown += 1;
    });
    const em = $('#searchEmpty'); if(em) em.classList.toggle('hidden', shown > 0);
  }else if(el.id === 'scReason'){
    if(sc) sc.reason = el.value;
  }else if(el.id === 'scAmount'){
    const v = parsePts(el.value);
    if(sc) sc.amount = isFinite(v) ? Math.max(0.1, Math.min(999, v)) : 0.1;
  }else if(el.id === 'qAmt'){
    const v = parsePts(el.value);
    qk.amount = isFinite(v) ? Math.max(0.1, Math.min(999, v)) : 0.1;
    syncQDock();
  }else if(el.id === 'qReasonC'){
    qk.reason = el.value;
    $$('.qbtn.reason').forEach(c => c.classList.toggle('on', c.dataset.v === qk.reason));
    const sm = $('.q-summary');
    if(sm) sm.innerHTML = qkSummaryHTML();
    syncQDock();
  }else if(el.id === 'qSearch'){
    qk.kw = el.value; applyQFilter();
  }else if(el.id === 'impAmt'){
    const v = parsePts(el.value);
    imp.amount = isFinite(v) ? Math.max(0.1, Math.min(999, v)) : 0.1;
  }else if(el.id === 'impSize'){
    imp.size = Math.max(2, Math.min(10, parseInt(el.value || '5', 10) || 5));
  }else if(el.id === 'impText'){
    imp.text = el.value;
  }else if(el.id === 'shotText'){
    if(shot) shot.text = el.value;
  }else if(el.id === 'shotAmt'){
    const v = parsePts(el.value);
    if(shot) shot.amount = isFinite(v) ? Math.max(0.1, Math.min(999, v)) : 0.1;
  }else if(el.dataset && el.dataset.qfill){
    /* 卡片「直接填最终分数」：实时标出「有改动 / 已一致」，并切换「改」按钮可用状态 */
    fillDirty(el);
  }else if(el.dataset && el.dataset.ssv){
    /* 手动设定分数：实时存档输入值并刷新「将 +X / 将 -X」提示 */
    if(ss){
      const k = el.dataset.ssv;
      const v = parsePts(el.value);
      ss.vals[k] = isFinite(v) ? r1(v) : 0;
      const cur = {cycle:cycleOfStudent(ss.sid), honor:honorOf(ss.sid), personal:personalOf(ss.sid)}[k];
      const diff = r1(ss.vals[k] - cur);
      const cell = el.closest('.ss-row') ? el.closest('.ss-row').querySelector('.ss-diff') : null;
      if(cell) cell.innerHTML = diff === 0 ? '<span class="muted">不变</span>'
        : '<span style="color:' + (diff > 0 ? 'var(--success)' : 'var(--danger)') + ';font-weight:800">' +
          (diff > 0 ? '将 +' + fmtPts(diff) : '将 ' + fmtPts(diff)) + ' 分</span>';
    }
  }else if(el.id === 'ssNote'){
    if(ss) ss.note = el.value;
  }else if(el.dataset && el.dataset.grid){
    markGridDirty();
  }else if(el.dataset && el.dataset.f && shot && shot.items){
    /* 识别结果表格里的就地编辑：改完立刻校验匹配，不用重新识别 */
    const i = parseInt(el.dataset.i, 10), it = shot.items[i];
    if(it){
      if(el.dataset.f === 'name'){
        const m = matchTarget(el.value);
        it.name = el.value; it.raw = el.value;
        if(m.target === 'student' && (m.level === 'exact' || m.level === 'surname' || m.level === 'fuzzy')){
          it.target = 'student'; it.id = m.sid; it.name = m.name; it.ok = true; it.hit = m.level; it.cands = [];
        }else if(m.target === 'group'){
          it.target = 'group'; it.id = m.gid; it.name = m.name; it.ok = true; it.hit = 'group'; it.cands = [];
        }else{
          it.target = 'student'; it.id = ''; it.ok = false; it.hit = 'none'; it.cands = m.cands || [];
        }
        const tr = el.closest('tr'), cell = tr ? tr.lastElementChild : null;
        if(cell){
          cell.innerHTML = it.ok
            ? (it.hit === 'exact' ? '<span class="tag t-green">精确匹配</span>'
               : it.hit === 'group' ? '<span class="tag t-gold">整组 / 整队</span>'
               : it.hit === 'surname' ? '<span class="tag t-blue">同姓匹配</span>'
               : '<span class="tag t-amber">字形相近</span>')
            : ((it.cands && it.cands.length)
                ? '<span class="tag t-gray">需确认</span><div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:6px">' +
                  it.cands.map(c => '<button class="btn btn-sm" data-act="shotUseCand" data-i="' + i + '" data-sid="' + c.sid + '">' +
                  esc(c.name) + ' ·' + Math.round(c.score * 100) + '%</button>').join('') + '</div>'
                : '<span class="tag t-gray">未找到</span>');
        }
        const tgt = $('#shotOkCount');
        if(tgt) tgt.textContent = shot.items.filter(x => x.ok && x.id).length;
      }else if(el.dataset.f === 'delta'){
        const v = parsePts(el.value);
        it.delta = isFinite(v) && v !== 0 ? r1(v) : r1(shot.amount || 2);
      }else if(el.dataset.f === 'reason'){
        it.reason = el.value;
      }
    }
  }
});

/* ═══════════════ 模式切换（权限）═══════════════ */
async function toggleMode(){
  if(mode === 'teacher'){
    try{ await apiJSON('/api/auth/logout', {method:'POST'}); }catch(e){}
    mode = 'student';
    switchView('student');
    toast('已切换到学生查看端');
    return;
  }
  openTeacherLogin();
}
function openTeacherLogin(){
  openModal('进入班主任模式',
    '<div class="field"><label>班主任密码</label><input id="teacherPassword" type="password" autocomplete="current-password" placeholder="请输入密码" style="height:48px;border:1px solid var(--line);border-radius:12px;padding:0 14px;font-size:16px;font-family:inherit"></div>' +
    '<div class="impact" style="margin-top:16px">密码由服务器验证；源码和浏览器数据中不会保存密码。</div>' +
    '<div class="modal-foot"><button class="btn" data-act="closeModal">取消</button>' +
    '<button class="btn btn-primary" data-act="doTeacherLogin">进入班主任模式</button></div>', 'sm');
}
function openPasswordChange(){
  openModal('修改班主任密码',
    '<div class="field"><label>当前密码</label><input id="currentPassword" type="password" autocomplete="current-password" style="height:48px;border:1px solid var(--line);border-radius:12px;padding:0 14px;font-size:16px;font-family:inherit"></div>' +
    '<div class="field" style="margin-top:16px"><label>新密码（至少 8 位）</label><input id="newPassword" type="password" autocomplete="new-password" style="height:48px;border:1px solid var(--line);border-radius:12px;padding:0 14px;font-size:16px;font-family:inherit"></div>' +
    '<div class="field" style="margin-top:16px"><label>再次输入新密码</label><input id="newPassword2" type="password" autocomplete="new-password" style="height:48px;border:1px solid var(--line);border-radius:12px;padding:0 14px;font-size:16px;font-family:inherit"></div>' +
    '<div class="modal-foot"><button class="btn" data-act="closeModal">取消</button>' +
    '<button class="btn btn-primary" data-act="doPasswordChange">修改密码</button></div>', 'sm');
}
document.addEventListener('click', async e => {
  const el = e.target.closest('[data-act="doTeacherLogin"]');
  if(!el) return;
  const input = $('#teacherPassword');
  const password = input ? input.value : '';
  if(!password){ toast('请输入密码', 'warn'); return; }
  try{
    await apiJSON('/api/auth/login', {method:'POST', body:JSON.stringify({password:password})});
    mode = 'teacher';
    closeModal();
    switchView('overview');
    toast('已进入班主任模式');
  }catch(err){
    toast('登录失败：' + err.message, 'err', 3000);
    if(input) input.select();
  }
});
document.addEventListener('click', async e => {
  const el = e.target.closest('[data-act="doPasswordChange"]');
  if(!el) return;
  const current = (($('#currentPassword') || {}).value || '');
  const next = (($('#newPassword') || {}).value || '');
  const next2 = (($('#newPassword2') || {}).value || '');
  if(next.length < 8){ toast('新密码至少需要 8 位', 'warn'); return; }
  if(next !== next2){ toast('两次新密码不一致', 'warn'); return; }
  try{
    await apiJSON('/api/auth/change-password', {
      method:'POST',
      body:JSON.stringify({currentPassword:current,newPassword:next})
    });
    closeModal();
    toast('班主任密码已修改');
  }catch(err){
    toast('密码修改失败：' + err.message, 'err', 3000);
  }
});

/* ═══════════════ 启动 ═══════════════ */
let READONLY = false;
function bindChrome(){
  $$('.nav-item').forEach(n => {
    const v = n.dataset.view;
    n.innerHTML = svg(NAV_ICON[v] || I.home) + '<span>' + (NAV_LABEL[v] || v) + '</span>';
    n.addEventListener('click', () => switchView(v));
  });
  $('#brandLogo').innerHTML = svg(BADGES.star);
  $('#menuBtn').innerHTML = svg('<path d="M3 6h18M3 12h18M3 18h18"/>');
  $('#btnPrint').innerHTML = svg(I.print) + '<span>打印</span>';
  $('#btnCSV').innerHTML = svg(I.file) + '<span>CSV</span>';
  $('#btnExport').innerHTML = svg(I.download) + '<span>备份</span>';
  $('#btnImport').innerHTML = svg(I.upload) + '<span>导入</span>';
  $('#menuBtn').addEventListener('click', () => {
    const open = !$('#sidebar').classList.contains('open');
    $('#sidebar').classList.toggle('open', open);
    $('#scrim').classList.toggle('show', open);
  });
  $('#scrim').addEventListener('click', () => { $('#sidebar').classList.remove('open'); $('#scrim').classList.remove('show'); });
  document.addEventListener('keydown', e => {
    if(e.key === 'Escape'){
      $('#sidebar').classList.remove('open'); $('#scrim').classList.remove('show');
      if(!$('#mask').classList.contains('hidden')) closeModal();
      if(!$('#fmask').classList.contains('hidden')) answerConfirm(false);
      return;
    }
    /* 卡片「填分」框：回车＝直接改成框里这个数字 */
    const el = e.target;
    if(el && el.dataset && el.dataset.qfill && e.key === 'Enter'){
      e.preventDefault();
      fillScore(el.dataset.qfill, el.value, el);
      return;
    }
    /* 方向键上下微调「填分」框，改完回车生效 */
    if(el && el.dataset && el.dataset.qfill && (e.key === 'ArrowUp' || e.key === 'ArrowDown')){
      const d = e.key === 'ArrowUp' ? 1 : -1;
      const cur = parsePts(el.value);
      const base = isFinite(cur) ? cur : (FILL_DIMS[qk.fillDim] || FILL_DIMS.personal).get(el.dataset.qfill);
      el.value = fmtPts(r1(Math.max(-9999, Math.min(99999, base + d))));
      fillDirty(el);
      return;
    }
  });
  $('#modePill').addEventListener('click', toggleMode);
  $('#btnPrint').addEventListener('click', () => window.print());
  $('#btnCSV').addEventListener('click', exportRecordsCSV);
  $('#btnExport').addEventListener('click', exportJSON);
  $('#btnImport').addEventListener('click', () => $('#importFile').click());
  $('#importFile').addEventListener('change', e => { const f = e.target.files[0]; if(f) importJSONFile(f); e.target.value = ''; });
}
async function init(){
  bindChrome();
  if(window.__READONLY__ && window.__SEED__){
    READONLY = true;
    STORES.forEach(s => data[s] = Array.isArray(window.__SEED__[s]) ? window.__SEED__[s] : []);
    const n = $('#envNotice'); n.classList.remove('hidden');
    n.innerHTML = svg(I.file) + '<span><b>这是一份只读离线副本</b>：内容为导出时的存档快照，不能修改、不会保存。如需继续使用，请回到正式工作台文件操作。</span>';
    const el = $('#saveStatus'), t = $('#saveText');
    if(el){ el.className = 'save-status s-saved'; t.textContent = '只读副本'; }
    render();
    return;
  }

  setStatus('saving');
  const n = $('#envNotice');
  try{
    /* 首次启动时，把现有 IndexedDB 快照作为一次性迁移源；之后服务器状态永远是唯一真源 */
    let legacyTables = null;
    const legacy = window.indexedDB;
    if(legacy){
      try{
        const oldName = 'teacher-workbench-' + WORKBENCH_ID;
        const oldReq = indexedDB.open(oldName);
        legacyTables = {};
        await new Promise(resolve => {
          oldReq.onerror = () => resolve();
          oldReq.onsuccess = async e => {
            const oldDb = e.target.result;
            const names = Array.from(oldDb.objectStoreNames);
            for(const name of STORES){
              if(!names.includes(name)) continue;
              legacyTables[name] = await new Promise(res => {
                try{
                  const req = oldDb.transaction(name,'readonly').objectStore(name).getAll();
                  req.onsuccess = () => res(req.result || []);
                  req.onerror = () => res([]);
                }catch(err){ res([]); }
              });
            }
            oldDb.close();
            resolve();
          };
        });
        if(!Object.keys(legacyTables).some(k => Array.isArray(legacyTables[k]) && legacyTables[k].length)){
          legacyTables = null;
        }
      }catch(e){ legacyTables = null; }
    }

    const tables = normalizeTables(await bootstrapAPI(legacyTables || {}));
    STORES.forEach(store => { data[store] = Array.isArray(tables[store]) ? tables[store] : []; });
    apiReady = true;

    if(n && location.protocol === 'file:'){
      n.classList.remove('hidden');
      n.innerHTML = svg(I.lock) + '<span>当前页面已连接到本机 SQLite 服务，数据不再只存在浏览器缓存中。</span>';
    }else if(n){
      n.classList.remove('hidden');
      n.innerHTML = svg(I.lock) + '<span>数据由服务器保存。</span>';
    }
    try{ currentStudentId = localStorage.getItem('twb:' + WORKBENCH_ID + ':studentId') || ''; }catch(e){}
    const r = activeRound(); if(r) rankRoundId = r.id;
    setStatus('saved');
  }catch(err){
    apiReady = false;
    if(n){
      n.classList.remove('hidden');
      n.innerHTML = svg(I.lock) + '<span><b>SQLite 服务未连接。</b>请先运行 <code>python3 server.py</code>，然后刷新页面。当前页面不会把修改当作已保存。</span>';
    }
    setStatus('unsaved');
    if(!data.students.length && !data.groups.length){
      seedFirstRun();
    }
  }
  render();
}

/* 首次装载完成的可等待句柄（供本机自检 / 自动化检查使用，不参与业务逻辑） */
window.__INIT__ = init();