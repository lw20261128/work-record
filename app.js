/* ================= 基础变量与配置 ================= */
const OPT_KEY = 'work_options_v1';
const FILTER_KEY = 'work_filters_v1';
const FILE_HANDLE_KEY = 'work_file_handle_v1';
const ATTACH_DIR_KEY = 'work_attach_dir_handle';
const REPORT_DIR_KEY = 'work_report_dir_handle';
const PERF_TEMPLATE_KEY = 'work_perf_template_handle';
const PERF_DIR_KEY = 'work_perf_dir_handle';
const DRAFT_KEY = 'work_draft_v1';
const REDACT_KEY = 'work_redact_names';
const API_KEY_STORAGE = 'work_deepseek_api_key';
const LAST_LOGIN_KEY = 'work_last_login_date';
const RECORDS_KEY = 'work_records_v1';
const SETTINGS_TS_KEY = 'work_settings_ts';
const FILE_FORMAT_VERSION = 2;

const STATUS_DONE = '已完成';
const PRIORITY_CLASS = { '紧急': 'urgent', '一般': 'normal', '长期': 'longterm' };

const DEFAULT_PROMPTS = {
  polish: "你是一个职场助理。请把下面这段口语化的工作记录，润色成正式的、书面化的工作汇报语言，保持原意，直接输出润色后的文字，不要任何多余的解释：\n\n",
  summary: "你是一个专业的职场汇报助手。请根据以下按类型分组的数据，写一份月度总结。格式如下：\n【X月 工作分类汇报】\n1. [工作类型]\n* [核心成果]：...\n* [遗留问题]：...\n【下一步计划】\n* ...\n直接输出结果不要废话。数据：\n",
  corpus: "",
  subtask: "只把原文里明确写出的步骤、环节或子项拆成子任务，不要补充原文没有的步骤，也不要漏掉已列出的项。每一项压成一句简短的话，用动词开头（如「导出明细」「核对金额」「提交审批」），不加序号、句末不加标点。原文没列出步骤时，就返回空，不要硬凑。",
  remark: "当备注是空的、需要用原文补充时：把原文里除工作内容、日期之外的补充信息（如渠道/平台、单据号、对接人、金额口径、待确认或待跟进事项）用一到两句话简明写出；不要重复工作内容里已经写过的部分；若原文没有这类补充信息，就留空。"
};

const DEFAULT_OPTIONS = {
  category: ['以旧换新', '资金划付', '审计', '费用结算', '项目开发', '直连平台'],
  priority: ['紧急', '一般', '长期'],
  progress: ['未开始', '进行中', '已完成'],
};

let records = [];
let options = loadOptions();
let savedFilters = loadFilters();
let fileHandle = null;
let pendingDataHandle = null;
let attachDirHandle = null;
let currentAttachments = [];
let visibleIds = new Set();

let calYear = new Date().getFullYear();
let selMonth = savedFilters.selMonth ?? null;
let editingId = null;
let manageTab = 'category';
let selectedIds = new Set();
let summaryFilterActive = false;
// 手机折叠态里已展开详情的记录 id（只记内存，不持久化；刷新即全部收起）
let expandedIds = new Set();

// AI 提示词缓存
function getPrompt(type) { return localStorage.getItem(`work_prompt_${type}`) || DEFAULT_PROMPTS[type]; }
function savePrompt(type, text) { localStorage.setItem(`work_prompt_${type}`, text); }

/* ================= 轻提示 ================= */
let toastTimer = null;
function showToast(msg, type = 'info', ms = 3000) {
  const el = document.getElementById('toast');
  if (!el) { console.log(msg); return; }
  el.textContent = msg;
  el.className = 'toast show' + (type === 'error' ? ' error' : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.className = 'toast'; }, ms);
}

// 选项读取：不再强制重置，只对缺失/为空的字段回退默认值
function normalizeOptionsLike(o) {
  const out = {};
  ['category', 'priority', 'progress'].forEach(k => {
    out[k] = o && Array.isArray(o[k]) && o[k].length
      ? o[k].map(v => String(v)).filter(v => v)
      : DEFAULT_OPTIONS[k].slice();
  });
  // 状态常量被多处逻辑依赖，缺失时补回，避免“完成”按钮写入不存在的选项
  if (!out.progress.includes(STATUS_DONE)) out.progress.push(STATUS_DONE);
  return out;
}
function loadOptions() {
  try {
    const o = JSON.parse(localStorage.getItem(OPT_KEY));
    if (o && typeof o === 'object') return normalizeOptionsLike(o);
  } catch (e) { console.log('读取选项失败', e); }
  return normalizeOptionsLike(DEFAULT_OPTIONS);
}
function saveOptions(o) { localStorage.setItem(OPT_KEY, JSON.stringify(o)); }

// 不外发的人名 / 单位名单（一行一个）
function getRedactNames() {
  return (localStorage.getItem(REDACT_KEY) || '').split('\n').map(s => s.trim()).filter(Boolean);
}
function setRedactNames(text) { localStorage.setItem(REDACT_KEY, String(text || '')); }

// 选项/提示词/名单改动后：本地存 + 若已绑定数据文件则一并写盘
function markSettingsSaved() { localStorage.setItem(SETTINGS_TS_KEY, String(Date.now())); }
function saveSettings() {
  saveOptions(options);
  markSettingsSaved();
  if (fileHandle) saveToFile().catch(() => {});
}
function loadFilters() {
  try { return JSON.parse(localStorage.getItem(FILTER_KEY)) || {}; } catch { return {}; }
}
function saveFilters(f) { localStorage.setItem(FILTER_KEY, JSON.stringify(f)); }

/* ================= 文件系统句柄 DB ================= */
function openDB() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('WorkAppDB', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('handles');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
function getHandle(db, key) {
  return new Promise((resolve) => {
    const tx = db.transaction('handles', 'readonly');
    const req = tx.objectStore('handles').get(key);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => resolve(null);
  });
}
function setHandle(db, key, val) {
  return new Promise((resolve) => {
    const tx = db.transaction('handles', 'readwrite');
    tx.objectStore('handles').put(val, key);
    tx.oncomplete = () => resolve();
  });
}
function delHandle(db, key) {
  return new Promise((resolve) => {
    const tx = db.transaction('handles', 'readwrite');
    tx.objectStore('handles').delete(key);
    tx.oncomplete = () => resolve();
  });
}

/* ================= 数据规范化与存取 ================= */
function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }
function pad(n) { return String(n).padStart(2, '0'); }
function todayStr() { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }

// 补齐老数据缺失的 id/created/数组字段，避免渲染直接抛错
function normalizeRecord(r) {
  if (!r || typeof r !== 'object') return null;
  const out = { ...r };
  if (!out.id) out.id = uid();
  out.title = String(out.title || '');
  const created = String(out.created || '').slice(0, 10);
  if (created) out.created = created;
  else {
    const ts = Number(out.timestamp);
    out.created = ts > 0 ? new Date(ts).toISOString().slice(0, 10) : todayStr();
  }
  out.due = out.due ? String(out.due).slice(0, 10) : '';
  out.remark = String(out.remark || '');
  out.src = out.src === 'mobile' ? 'mobile' : '';   // 来源标记：'mobile' = 手机录入，其余为空（电脑录入）
  if (!Array.isArray(out.subtasks)) out.subtasks = [];
  if (!Array.isArray(out.attachments)) out.attachments = [];
  return out;
}
function normalizeRecords(arr) { return arr.map(normalizeRecord).filter(Boolean); }
function recordKey(r) { return `${r.created || ''}|${r.title || ''}`; }

function readLocalRecords() {
  try {
    const a = JSON.parse(localStorage.getItem(RECORDS_KEY) || '[]');
    return Array.isArray(a) ? normalizeRecords(a) : [];
  } catch { return []; }
}
function newestTs(arr) { return arr.reduce((m, r) => Math.max(m, Number(r.timestamp) || 0), 0); }

// 是否为手机设备（iPhone/iPad/安卓手机）：给新建的待办打「来自移动端」的来源标记
function isMobileDevice() {
  try {
    const ua = String((navigator && navigator.userAgent) || '');
    if (/iPhone|iPad|iPod|Android|Mobile|Windows Phone/i.test(ua)) return true;
    if (/Macintosh/.test(ua) && Number((navigator && navigator.maxTouchPoints) || 0) > 1) return true;  // iPadOS 13+ 伪装成 Mac
    return false;
  } catch (e) { return false; }
}

// 记录合并：并集、按 id 或「创建日+标题」去重；同一事项两边都有时取时间戳较新的一份
function mergeRecordLists(base, extra) {
  const out = (base || []).slice();
  const byId = new Map(out.map(r => [r.id, r]));
  const byKey = new Map(out.map(r => [recordKey(r), r]));
  (extra || []).forEach(r => {
    const hit = byId.get(r.id) || byKey.get(recordKey(r));
    if (hit) {
      if ((Number(r.timestamp) || 0) > (Number(hit.timestamp) || 0)) Object.assign(hit, r);
      return;
    }
    out.push(r); byId.set(r.id, r); byKey.set(recordKey(r), r);
  });
  return out;
}

async function readFileData() {
  if (!fileHandle) return null;
  try {
    const file = await fileHandle.getFile();
    const text = await file.text();
    if (!text.trim()) return null;
    const data = JSON.parse(text);
    // 兼容旧格式：文件是纯记录数组时，只有记录、没有设置
    if (Array.isArray(data)) return { records: normalizeRecords(data), format: 1 };
    if (data && typeof data === 'object') {
      return {
        records: Array.isArray(data.records) ? normalizeRecords(data.records) : [],
        options: data.options && typeof data.options === 'object' ? data.options : null,
        prompts: data.prompts && typeof data.prompts === 'object' ? data.prompts : null,
        redactNames: typeof data.redactNames === 'string' ? data.redactNames : null,
        savedAt: typeof data.savedAt === 'string' ? data.savedAt : '',
        format: data.format || 1
      };
    }
    return null;
  } catch (e) { console.error('读取数据文件失败', e); return null; }
}

function buildFilePayload() {
  return {
    app: '工作记录表',
    format: FILE_FORMAT_VERSION,
    savedAt: new Date().toISOString(),
    options: options,
    prompts: { polish: getPrompt('polish'), corpus: getPrompt('corpus'), summary: getPrompt('summary'), subtask: getPrompt('subtask'), remark: getPrompt('remark') },
    redactNames: localStorage.getItem(REDACT_KEY) || '',
    records: records
  };
}

async function saveToFile() {
  if (!fileHandle) return false;
  try {
    const writable = await fileHandle.createWritable();
    await writable.write(JSON.stringify(buildFilePayload(), null, 2));
    await writable.close();
    return true;
  } catch (e) {
    console.error(e);
    showToast('写入数据文件失败，本次修改只存在浏览器缓存中：' + (e.message || e), 'error', 8000);
    return false;
  }
}

// 数据文件里的设置（三项列表 / 五个提示词 / 不外发名单）回填到内存与浏览器缓存
function applySettingsFromFile(data) {
  let changed = false;
  if (data.options) { options = normalizeOptionsLike(data.options); saveOptions(options); changed = true; }
  if (data.prompts) {
    ['polish', 'corpus', 'summary', 'subtask', 'remark'].forEach(k => {
      if (typeof data.prompts[k] === 'string') { savePrompt(k, data.prompts[k]); changed = true; }
    });
  }
  if (typeof data.redactNames === 'string') { setRedactNames(data.redactNames); changed = true; }
  return changed;
}

// 读绑定的数据文件，把「文件里的设置/记录」与「浏览器缓存」合并（不覆盖、不丢）
async function loadFromDataFile() {
  const fileData = await readFileData();
  if (!fileData) return;
  // 设置：文件里有设置才回填；浏览器设置比文件新（多半是上次写文件失败）则保留浏览器版本
  const fileHasSettings = !!(fileData.options || fileData.prompts || typeof fileData.redactNames === 'string');
  const fileSavedAt = Date.parse(fileData.savedAt || '') || 0;
  const localSettingsAt = Number(localStorage.getItem(SETTINGS_TS_KEY) || 0);
  if (fileHasSettings && localSettingsAt > fileSavedAt + 5000) {
    showToast('浏览器里的设置（类型/提示词/名单）比数据文件新，已保留浏览器版本。到【管理】点一次保存即可写回文件。', 'error', 8000);
  } else {
    applySettingsFromFile(fileData);
  }
  // 记录：文件与浏览器取并集（去重），这样两边来回切都不丢
  const fileRecords = fileData.records || [];
  const localRecords = readLocalRecords();
  if (fileRecords.length) {
    records = mergeRecordLists(localRecords, fileRecords);
    try { localStorage.setItem(RECORDS_KEY, JSON.stringify(records)); } catch (e) {}
  }
}

async function initDataFile() {
  try {
    const db = await openDB();
    const savedHandle = await getHandle(db, FILE_HANDLE_KEY);
    if (savedHandle) {
      const permission = await savedHandle.queryPermission({ mode: 'readwrite' });
      if (permission === 'granted') {
        fileHandle = savedHandle;
        await loadFromDataFile();
      } else {
        // 浏览器重启后权限会退回，需要用户点一下「恢复数据文件连接」重新授权
        pendingDataHandle = savedHandle;
      }
    }
  } catch (e) { console.log('恢复数据文件失败', e); }
  if (!records.length) records = readLocalRecords();
  updateDataFileUI();
}

function updateDataFileUI() {
  const label = document.getElementById('dataFileLabel');
  const reBtn = document.getElementById('btnReconnectData');
  const unBtn = document.getElementById('btnUnbindData');
  if (fileHandle) {
    if (label) label.textContent = `数据文件：${fileHandle.name}（每次保存自动写回）`;
    if (reBtn) reBtn.style.display = 'none';
    if (unBtn) unBtn.style.display = '';
  } else if (pendingDataHandle) {
    if (label) label.textContent = `数据文件：${pendingDataHandle.name}（浏览器重启后需重新授权）`;
    if (reBtn) reBtn.style.display = '';
    if (unBtn) unBtn.style.display = '';
  } else {
    if (label) label.textContent = '数据文件：未绑定（点「绑定自动保存」选一个 .json）';
    if (reBtn) reBtn.style.display = 'none';
    if (unBtn) unBtn.style.display = 'none';
  }
  // 顶部提示条：仅在「需要重新授权」时出现，点一下即连接
  const banner = document.getElementById('dataFileBanner');
  if (banner) {
    if (pendingDataHandle) {
      const nm = document.getElementById('dataFileBannerName');
      if (nm) nm.textContent = pendingDataHandle.name;
      banner.style.display = 'flex';
    } else {
      banner.style.display = 'none';
    }
  }
}

function saveData() {
  try {
    localStorage.setItem(RECORDS_KEY, JSON.stringify(records));
  } catch (e) {
    console.error(e);
    showToast('浏览器缓存已满，本地副本未保存。请立即用【导出 Excel】或【绑定自动保存】做备份。', 'error', 10000);
  }
  saveToFile();
  scheduleCloudPush();
}

/* ================= 云端同步（Gitee 私有仓库，上传前加密） ================= */
const GITEE_TOKEN_KEY = 'work_gitee_token';
const GITEE_REPO_KEY = 'work_gitee_repo';
const GITEE_LAST_SYNC_KEY = 'work_gitee_last_sync';
const GITEE_LOCAL_BAK_KEY = 'work_records_backup_before_sync_local';
const GITEE_CLOUD_BAK_KEY = 'work_records_backup_before_sync_cloud';
const GITEE_API_BASE = 'https://gitee.com/api/v5';
const GITEE_FILE_PATH = 'todos.json';
const GITEE_SCHEMA_VERSION = 2;    // 2 = 记录 + 选项列表 + 删除墓碑（deleted）
const GITEE_PBKDF2_ITER = 150000;
const GITEE_PASS_SKEY = 'work_gitee_pass_session';
const GITEE_PASS_LKEY = 'work_gitee_pass_local';

// 主密码默认只记在本次浏览器会话（sessionStorage）：刷新不用再输，关掉浏览器/标签页即清空。
// 勾了「记住主密码」则另存到本设备（localStorage），下次打开不用再输；断开同步或取消勾选即清掉。
let giteePassword = '';
let giteePushTimer = null;
let giteePushing = false;
let giteeState = 'idle';       // idle | ok | busy | error
let giteeStateMsg = '';
let pendingCloudPull = false;

function giteeToken() { return localStorage.getItem(GITEE_TOKEN_KEY) || ''; }
function giteeRepo() { return localStorage.getItem(GITEE_REPO_KEY) || ''; }
function giteeConnected() { return !!(giteeToken() && giteeRepo()); }

function rememberSessionPassword(pass) {
  giteePassword = pass || '';
  try {
    if (giteePassword) sessionStorage.setItem(GITEE_PASS_SKEY, giteePassword);
    else sessionStorage.removeItem(GITEE_PASS_SKEY);
  } catch (e) {}
}
// 勾了「记住主密码」→ 把主密码存到本设备 localStorage；没勾 → 清掉本设备记的那份
function setDevicePassword(pass, remember) {
  try {
    if (remember && pass) localStorage.setItem(GITEE_PASS_LKEY, pass);
    else localStorage.removeItem(GITEE_PASS_LKEY);
  } catch (e) {}
}
function devicePasswordRemembered() {
  try { return !!localStorage.getItem(GITEE_PASS_LKEY); } catch (e) { return false; }
}
function loadSessionPassword() {
  let p = '';
  try { p = sessionStorage.getItem(GITEE_PASS_SKEY) || ''; } catch (e) {}
  if (!p) { try { p = localStorage.getItem(GITEE_PASS_LKEY) || ''; } catch (e) {} }
  giteePassword = p;
}

function utf8ToBase64(str) { return btoa(unescape(encodeURIComponent(str))); }
function base64ToUtf8(b64) { return decodeURIComponent(escape(atob(String(b64 || '').replace(/\s/g, '')))); }
function bytesToBase64(bytes) { const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes); let s = ''; for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]); return btoa(s); }
function base64ToBytes(b64) { const s = atob(String(b64 || '').replace(/\s/g, '')); const a = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) a[i] = s.charCodeAt(i); return a; }

async function giteeDeriveKey(password, salt, iterations) {
  if (typeof crypto === 'undefined' || !crypto.subtle) throw new Error('当前页面环境不支持加密接口（需要 https 页面或本地 file 页面）');
  const baseKey = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' },
    baseKey, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']
  );
}

// 每次加密都用新的随机 salt/iv；仓库里只留密文 + 解密所需的参数
async function encryptCloudPayload(payload, password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await giteeDeriveKey(password, salt, GITEE_PBKDF2_ITER);
  const cipherBuf = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(JSON.stringify(payload)));
  return {
    app: '工作记录表-云端',
    schemaVersion: GITEE_SCHEMA_VERSION,
    enc: 'AES-256-GCM', kdf: 'PBKDF2-SHA256', iter: GITEE_PBKDF2_ITER,
    salt: bytesToBase64(salt), iv: bytesToBase64(iv), cipher: bytesToBase64(cipherBuf),
    savedAt: new Date().toISOString()
  };
}

async function decryptCloudEnvelope(env, password) {
  if (!env || typeof env !== 'object' || !env.cipher || !env.salt || !env.iv) throw new Error('云端文件不是本工具的加密格式');
  const key = await giteeDeriveKey(password, base64ToBytes(env.salt), Number(env.iter) || GITEE_PBKDF2_ITER);
  let plainBuf;
  try {
    plainBuf = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: base64ToBytes(env.iv) }, key, base64ToBytes(env.cipher));
  } catch (e) { throw new Error('主密码不对，解不开云端数据（没有改动任何东西）'); }
  return JSON.parse(new TextDecoder().decode(plainBuf));
}

// 云端存：待办记录 + 三个选项列表 + 删除墓碑 + 提示词/脱敏名单/API Key（整体 AES 加密，Gitee 上只见密文）
function buildCloudPayload() {
  return {
    schemaVersion: GITEE_SCHEMA_VERSION,
    savedAt: new Date().toISOString(),
    settingsUpdatedAt: Number(localStorage.getItem(SETTINGS_TS_KEY) || 0),
    options: options, records: records, deleted: readTombstones(),
    prompts: { polish: getPrompt('polish'), corpus: getPrompt('corpus'), summary: getPrompt('summary'), subtask: getPrompt('subtask'), remark: getPrompt('remark') },
    redactNames: localStorage.getItem(REDACT_KEY) || '',
    apiKey: localStorage.getItem(API_KEY_STORAGE) || ''
  };
}

function mergeCloudOptions(cloudOpts) {
  let changed = false;
  ['category', 'priority', 'progress'].forEach(k => {
    const add = Array.isArray(cloudOpts && cloudOpts[k]) ? cloudOpts[k].map(String).filter(Boolean) : [];
    add.forEach(v => { if (!options[k].includes(v)) { options[k].push(v); changed = true; } });
  });
  if (changed) saveOptions(options);
  return changed;
}

// 同一事项两边内容不一样（不算 timestamp 本身）的条数 —— 用于合并后的「有冲突」提醒
// 只认同一个 id 被两边改出了不同内容；仅靠「创建日+标题」兜底对上的（多半是同一件事的旧副本）不算冲突
function countCloudConflicts(localList, cloudList) {
  const sig = r => { const c = Object.assign({}, r); delete c.timestamp; return JSON.stringify(c); };
  const byId = new Map((localList || []).map(r => [r.id, r]));
  let n = 0;
  (cloudList || []).forEach(r => {
    const hit = byId.get(r.id);
    if (hit && sig(hit) !== sig(r)) n++;
  });
  return n;
}

function saveSyncSnapshots(localList, cloudList) {
  try {
    const at = new Date().toISOString();
    localStorage.setItem(GITEE_LOCAL_BAK_KEY, JSON.stringify({ savedAt: at, records: localList }));
    localStorage.setItem(GITEE_CLOUD_BAK_KEY, JSON.stringify({ savedAt: at, records: cloudList }));
  } catch (e) { console.log('保存合并前备份失败', e); }
}

/* 删除墓碑：记下「哪个 id 被删过、什么时候删的」。
   没有它的话，删除后自动推送前那一步「先拉云端合并」会把删掉的条目又并回本地，等于删不掉。 */
const GITEE_DELETED_KEY = 'work_deleted_v1';
const GITEE_TOMBSTONE_MAX = 500;                       // 最多留 500 条删除记录
const GITEE_TOMBSTONE_TTL = 180 * 24 * 3600 * 1000;    // 超过 180 天的删除记录自动清掉

function readTombstones() {
  try {
    const a = JSON.parse(localStorage.getItem(GITEE_DELETED_KEY) || '[]');
    return Array.isArray(a) ? a.filter(x => x && x.id).map(x => ({ id: String(x.id), at: Number(x.at) || 0 })) : [];
  } catch (e) { return []; }
}
function writeTombstones(list) {
  const now = Date.now();
  const byId = new Map();
  (list || []).forEach(t => {
    if (!t || !t.id) return;
    const at = Number(t.at) || 0;
    if (now - at > GITEE_TOMBSTONE_TTL) return;
    const id = String(t.id);
    byId.set(id, { id, at: Math.max(at, byId.has(id) ? byId.get(id).at : 0) });
  });
  const out = Array.from(byId.values()).sort((a, b) => b.at - a.at).slice(0, GITEE_TOMBSTONE_MAX);
  try { localStorage.setItem(GITEE_DELETED_KEY, JSON.stringify(out)); } catch (e) { console.error(e); }
  return out;
}
function addTombstones(ids) {
  const now = Date.now();
  const list = readTombstones();
  (ids || []).forEach(id => { if (id) list.push({ id: String(id), at: now }); });
  return writeTombstones(list);
}
function tombstoneMap(list) {
  const m = new Map();
  (list || readTombstones()).forEach(t => {
    const at = Number(t.at) || 0;
    const old = m.get(t.id);
    if (old === undefined || at > old) m.set(t.id, at);
  });
  return m;
}
// 被删过、且删除时间不早于这条记录的时间 → 认为它确实该消失；删完之后又重新建的同名条目（timestamp 更新）会保留
function isDeletedByTombstone(r, map) {
  const at = (map || tombstoneMap()).get(r.id);
  return at !== undefined && at >= (Number(r.timestamp) || 0);
}

// 把云端内容并进本地：和「导入数据」同一套去重（先 id，后 创建日+标题 兜底），同一条取较新
// 被墓碑标记为「已删」的条目不会并回来；云端带来的删除记录也会让本地对应条目消失
// 合并前先把两边的数据各存一份到本地备份，冲突条数一并返回给调用方提示
function applyCloudPayload(payload) {
  const p = payload || {};
  const list = Array.isArray(p) ? p : (Array.isArray(p.records) ? p.records : []);
  const cloudRecords = normalizeRecords(list);
  if (Array.isArray(p.deleted) && p.deleted.length) writeTombstones(readTombstones().concat(p.deleted));
  const tomb = tombstoneMap();
  const localBefore = records.slice();
  const keep = arr => arr.filter(r => !isDeletedByTombstone(r, tomb));
  const localLive = keep(localBefore);
  const cloudLive = keep(cloudRecords);
  const conflicts = countCloudConflicts(localLive, cloudLive);
  if (cloudLive.length) saveSyncSnapshots(localLive, cloudLive);
  records = mergeRecordLists(localLive, cloudLive);
  let optionsChanged = false;
  if (p.options && typeof p.options === 'object') optionsChanged = mergeCloudOptions(p.options);
  // 设置（提示词 / 脱敏名单 / API Key）：以「最近保存的一端为准」——云端设置更新时间更新才回填本机
  let settingsChanged = false;
  const cloudSettingsAt = Number(p.settingsUpdatedAt || 0);
  const localSettingsAt = Number(localStorage.getItem(SETTINGS_TS_KEY) || 0);
  if (cloudSettingsAt > localSettingsAt + 500) {
    if (p.prompts && typeof p.prompts === 'object') {
      ['polish', 'corpus', 'summary', 'subtask', 'remark'].forEach(k => {
        if (typeof p.prompts[k] === 'string') savePrompt(k, p.prompts[k]);
      });
    }
    if (typeof p.redactNames === 'string') setRedactNames(p.redactNames);
    if (typeof p.apiKey === 'string') {
      if (p.apiKey) localStorage.setItem(API_KEY_STORAGE, p.apiKey);
      else localStorage.removeItem(API_KEY_STORAGE);
    }
    localStorage.setItem(SETTINGS_TS_KEY, String(cloudSettingsAt));
    settingsChanged = true;
  }
  const beforeIds = new Set(localBefore.map(r => r.id));
  const afterIds = new Set(records.map(r => r.id));
  let added = 0, removed = 0;
  records.forEach(r => { if (!beforeIds.has(r.id)) added++; });
  localBefore.forEach(r => { if (!afterIds.has(r.id)) removed++; });
  return { added, removed, conflicts, optionsChanged, settingsChanged, cloudCount: cloudLive.length };
}

function persistRecordsLocalOnly() {
  try { localStorage.setItem(RECORDS_KEY, JSON.stringify(records)); } catch (e) { console.error(e); }
}

async function giteeGetRepoInfo(fullName, token) {
  const tk = token || giteeToken();
  let res;
  try { res = await fetch(`${GITEE_API_BASE}/repos/${fullName}?access_token=${encodeURIComponent(tk)}`); }
  catch (e) { throw new Error('网络不通，连不上 gitee.com'); }
  if (res.status === 404) return null;
  if (!res.ok) throw new Error('检查 Gitee 仓库失败（HTTP ' + res.status + '）——请确认令牌只勾了 projects 权限、仓库名写对了');
  return res.json();
}

async function giteeGetCloudFile(fullName, token) {
  const tk = token || giteeToken();
  let res;
  try { res = await fetch(`${GITEE_API_BASE}/repos/${fullName}/contents/${GITEE_FILE_PATH}?access_token=${encodeURIComponent(tk)}`); }
  catch (e) { throw new Error('网络不通，连不上 gitee.com'); }
  if (res.status === 404) return null;
  if (!res.ok) throw new Error('读取云端失败（HTTP ' + res.status + '）');
  const data = await res.json();
  return { sha: data.sha || '', text: base64ToUtf8(data.content || '') };
}

async function giteePutCloudFile(fullName, text, sha, token) {
  const tk = token || giteeToken();
  const url = `${GITEE_API_BASE}/repos/${fullName}/contents/${GITEE_FILE_PATH}`;
  const message = 'sync ' + new Date().toISOString();
  const content = utf8ToBase64(text);
  // Gitee 的 contents 接口：新建文件必须用 POST；更新已有文件必须带 sha 用 PUT
  // （早前统一用 PUT，遇到新仓库还没有 todos.json 时会被拒：「sha is missing」）
  async function send(method, useSha) {
    const body = { access_token: tk, content, message };
    if (useSha) body.sha = useSha;
    let res;
    try {
      res = await fetch(url, { method, headers: { 'Content-Type': 'application/json;charset=UTF-8' }, body: JSON.stringify(body) });
    } catch (e) { throw new Error('网络不通，连不上 gitee.com'); }
    if (res.ok) { const out = await res.json().catch(() => ({})); return out && out.content ? (out.content.sha || '') : ''; }
    if (res.status === 401 || res.status === 403) throw new Error('令牌无效或没有权限（HTTP ' + res.status + '）');
    const detail = await res.text().catch(() => '');
    const err = new Error('写入云端失败（HTTP ' + res.status + '）' + (detail ? '：' + detail.slice(0, 120) : ''));
    err.conflict = res.status === 409 || res.status === 422 || /sha|冲突|conflict|already|does not match|已存在/i.test(detail);
    throw err;
  }
  if (sha) return send('PUT', sha);
  try {
    return await send('POST', '');
  } catch (e) {
    // 其实文件已经存在（只是我们这次没拿到 sha）→ 重新读一次 sha 再用 PUT 写入
    if (e && e.conflict) {
      const again = await giteeGetCloudFile(fullName, tk);
      if (again && again.sha) return send('PUT', again.sha);
    }
    throw e;
  }
}

function setGiteeState(state, msg) { giteeState = state; giteeStateMsg = msg || ''; updateGiteeUI(); }

function updateGiteeUI() {
  const label = document.getElementById('giteeLabel');
  const syncBtn = document.getElementById('btnGiteeSyncNow');
  const disBtn = document.getElementById('btnGiteeDisconnect');
  const bakBtn = document.getElementById('btnSyncBackup');
  const conn = giteeConnected();
  if (syncBtn) syncBtn.style.display = conn ? '' : 'none';
  if (disBtn) disBtn.style.display = conn ? '' : 'none';
  if (bakBtn) bakBtn.style.display = localStorage.getItem(GITEE_LOCAL_BAK_KEY) ? '' : 'none';
  if (!label) return;
  if (!conn) { label.textContent = '云端同步：未连接' + (giteeStateMsg ? '（' + giteeStateMsg + '）' : ''); return; }
  const last = Number(localStorage.getItem(GITEE_LAST_SYNC_KEY) || 0);
  const st = giteeState === 'ok' ? '已同步' : giteeState === 'busy' ? '同步中…' : giteeState === 'error' ? '同步失败' : '已连接';
  const pwd = giteePassword ? '' : '；未输入主密码（输入后点「🔄 立即同步」，关浏览器前不用再输）';
  label.textContent = `云端同步：${giteeRepo()}（加密上传）· ${st}${giteeStateMsg ? '：' + giteeStateMsg : ''} · 上次成功 ${last ? new Date(last).toLocaleString() : '还没同步过'}${pwd}`;
}

function flushPendingCloudPull() {
  if (!pendingCloudPull) return;
  pendingCloudPull = false;
  giteePull({ silent: true });
}

// 拉取云端 → 解密 → 与本地合并。正在行内编辑（editingId 非空）时先记下，等保存/取消后再拉
async function giteePull(opts) {
  opts = opts || {};
  if (!giteeConnected()) return false;
  if (editingId) { pendingCloudPull = true; setGiteeState('idle', '正在编辑，保存或取消后再拉取'); return false; }
  if (!giteePassword) { setGiteeState('idle', '未输入主密码'); return false; }
  setGiteeState('busy', '正在拉取…');
  try {
    const file = await giteeGetCloudFile(giteeRepo());
    if (!file || !file.text.trim()) { setGiteeState('ok', '云端还没有数据'); return true; }
    let env;
    try { env = JSON.parse(file.text); } catch (e) { throw new Error('云端文件不是合法 JSON'); }
    const payload = await decryptCloudEnvelope(env, giteePassword);
    const r = applyCloudPayload(payload);
    persistRecordsLocalOnly();
    saveToFile();
    refreshOptionSelects(); renderCalendar(); render();
    localStorage.setItem(GITEE_LAST_SYNC_KEY, String(Date.now()));
    setGiteeState('ok');
    if (r.conflicts > 0) showToast(`已合并：其中 ${r.conflicts} 条在本机或另一台设备上被改过，已自动保留较新的那一版（合并前的两份数据已存本地备份，可点「⬇️ 下载合并前备份」导出）。`, 'info', 7000);
    else if (!opts.silent) showToast(`已从云端拉取：新增 ${r.added} 条${r.removed ? `，按删除记录去掉 ${r.removed} 条` : ''}。`, 'info', 3500);
    return true;
  } catch (e) {
    setGiteeState('error', e.message || String(e));
    if (!opts.silent) showToast('拉取云端失败：' + (e.message || e), 'error', 6000);
    return false;
  }
}

// 推送：先拉一次合并（避免把另一台刚写的盖掉）→ 加密 → PUT（带 sha）；云端刚被改过就重拉合并、静默重试一次
async function giteePushOnce(attempt) {
  attempt = attempt || 0;
  const fullName = giteeRepo();
  const file = await giteeGetCloudFile(fullName);
  let sha = '';
  if (file && file.text.trim()) {
    sha = file.sha || '';
    let env = null;
    try { env = JSON.parse(file.text); } catch (e) { env = null; }
    if (!env || !env.cipher) throw new Error('云端已有内容但不是本工具写入的加密格式，为了不覆盖它，本次没有上传');
    const payload = await decryptCloudEnvelope(env, giteePassword);
    const r = applyCloudPayload(payload);
    if (r.added || r.optionsChanged || r.settingsChanged) {
      persistRecordsLocalOnly();
      saveToFile();
      refreshOptionSelects(); renderCalendar(); render();
    }
  }
  const envelope = await encryptCloudPayload(buildCloudPayload(), giteePassword);
  try {
    await giteePutCloudFile(fullName, JSON.stringify(envelope, null, 2), sha);
  } catch (e) {
    if (e && e.conflict && attempt < 1) return giteePushOnce(attempt + 1);
    throw e;
  }
  localStorage.setItem(GITEE_LAST_SYNC_KEY, String(Date.now()));
}

// 本地保存永远优先：云端只是尽力而为，失败不影响本地数据
async function giteePush(opts) {
  opts = opts || {};
  if (!giteeConnected()) return false;
  if (!giteePassword) { setGiteeState('idle', '未输入主密码，本次只存本地'); return false; }
  if (giteePushing) { scheduleCloudPush(); return false; }
  giteePushing = true;
  setGiteeState('busy', '正在上传…');
  try {
    await giteePushOnce(0);
    setGiteeState('ok');
    if (opts.loud) showToast('已同步到云端。', 'info', 3000);
    return true;
  } catch (e1) {
    await new Promise(r => setTimeout(r, 2000));   // 网络抖动/限流：静默重试一次
    try {
      await giteePushOnce(0);
      setGiteeState('ok');
      return true;
    } catch (e2) {
      setGiteeState('error', (e2 && e2.message) || String(e2));
      return false;
    }
  } finally {
    giteePushing = false;
  }
}

function scheduleCloudPush() {
  if (!giteeConnected()) return;
  if (!giteePassword) { updateGiteeUI(); return; }
  clearTimeout(giteePushTimer);
  giteePushTimer = setTimeout(() => { giteePush({ silent: true }); }, 3000);   // 3 秒防抖
}

function parseRepoFullName(raw) {
  return String(raw || '').trim()
    .replace(/^https?:\/\/gitee\.com\//i, '')
    .replace(/\.git$/i, '')
    .replace(/^\/+|\/+$/g, '');
}

document.getElementById('btnExportJsonFile').onclick = () => {
  const blob = new Blob([JSON.stringify(buildFilePayload(), null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `工作记录表_${todayStr()}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  showToast('已导出 JSON 文件（在「下载」里）。手机上也能用这个文件。', 'info', 4500);
};

document.getElementById('btnGiteeConnect').onclick = async () => {
  const tokenEl = document.getElementById('giteeTokenInput');
  const repoEl = document.getElementById('giteeRepoInput');
  const passEl = document.getElementById('giteePassInput');
  const rememberEl = document.getElementById('giteePassRemember');
  const token = ((tokenEl && tokenEl.value) || '').trim();
  const repoFull = parseRepoFullName(repoEl && repoEl.value);
  const pass = (passEl && passEl.value) || '';
  const remember = !!(rememberEl && rememberEl.checked);
  if (!token) { showToast('请先在「Gitee 私人令牌」框里粘贴令牌（只勾 projects 权限）。', 'error', 5000); return; }
  if (!/^[\w.-]+\/[\w.-]+$/.test(repoFull)) { showToast('仓库要写成「你的Gitee用户名/仓库名」，例如 liuwei/work-record-data。', 'error', 5000); return; }
  if (pass.length < 8) { showToast('主密码至少 8 位——它用来加密云端数据，忘了就打不开云端了。', 'error', 5000); return; }

  setGiteeState('busy', '正在连接 Gitee…');
  try {
    let repoFullName = repoFull;
    let info = await giteeGetRepoInfo(repoFullName, token);
    if (!info) {
      const repoName = repoFull.split('/')[1];
      const res = await fetch(`${GITEE_API_BASE}/user/repos`, {
        method: 'POST', headers: { 'Content-Type': 'application/json;charset=UTF-8' },
        body: JSON.stringify({ access_token: token, name: repoName, private: true, auto_init: true, description: '工作记录表 云端待办（加密保存）' })
      });
      if (!res.ok) {
        const t = await res.text().catch(() => '');
        throw new Error('没找到仓库 ' + repoFull + '，自动新建也没成功（HTTP ' + res.status + '）。请到 gitee.com 手动新建同名私有仓库（勾「使用 Readme 初始化」）再回来点连接。' + (t ? ' ' + t.slice(0, 100) : ''));
      }
      const created = await res.json().catch(() => null);
      const createdFull = created && (created.full_name || (created.owner && created.owner.login ? `${created.owner.login}/${created.name}` : ''));
      if (createdFull) repoFullName = createdFull;      // 用户名写错时以 Gitee 实际建在哪为准
      if (repoEl && createdFull) repoEl.value = createdFull;
      info = await giteeGetRepoInfo(repoFullName, token);
    }
    if (!info) throw new Error('找不到仓库 ' + repoFullName + '：请确认「用户名」是你自己的 Gitee 用户名（不是邮箱/手机号）');
    if (info.private !== true) throw new Error('这个仓库是公开的（或拿不到私有标记 private=' + JSON.stringify(info.private) + '）：云端只能存进私有仓库，已停止，没有写入任何数据。请把它改成私有或换一个私有仓库再试。');

    const file = await giteeGetCloudFile(repoFullName, token);
    let merged = null;
    if (file && file.text.trim()) {
      let env = null;
      try { env = JSON.parse(file.text); } catch (e) { env = null; }
      if (!env || !env.cipher) throw new Error('云端 todos.json 已有内容，但不是本工具的加密格式。为安全起见没有覆盖它。');
      const payload = await decryptCloudEnvelope(env, pass);
      localStorage.setItem(GITEE_TOKEN_KEY, token);
      localStorage.setItem(GITEE_REPO_KEY, repoFullName);
      rememberSessionPassword(pass);
      setDevicePassword(pass, remember);
      merged = applyCloudPayload(payload);
      persistRecordsLocalOnly();
      saveToFile();
      refreshOptionSelects(); renderCalendar(); render();
    } else {
      localStorage.setItem(GITEE_TOKEN_KEY, token);
      localStorage.setItem(GITEE_REPO_KEY, repoFullName);
      rememberSessionPassword(pass);
      setDevicePassword(pass, remember);
    }
    if (passEl) passEl.value = '';
    const pushed = await giteePush({ silent: true });
    if (!pushed) scheduleCloudPush();
    setGiteeState(pushed ? 'ok' : 'error', pushed ? '' : '连接成功，但第一次上传没成功（稍后会自动再试）');
    if (merged && merged.conflicts > 0) showToast(`连接成功；其中 ${merged.conflicts} 条在本机或云端被改过，已自动保留较新的那一版（先存了两份合并前备份）。`, 'info', 7000);
    else showToast('云端同步已开启：' + repoFullName + '。以后每次保存会自动加密上传。', 'info', 5000);
  } catch (e) {
    setGiteeState('error', e.message || String(e));
    showToast('连接失败：' + (e.message || e), 'error', 9000);
  }
};

document.getElementById('btnGiteeSyncNow').onclick = async () => {
  const passEl = document.getElementById('giteePassInput');
  const rememberEl = document.getElementById('giteePassRemember');
  if (passEl && passEl.value) {
    rememberSessionPassword(passEl.value);
    setDevicePassword(passEl.value, !!(rememberEl && rememberEl.checked));
  }
  if (!giteeConnected()) { showToast('还没连接云端同步：先填主密码、令牌、仓库，再点「连接并开启同步」。', 'error', 5000); return; }
  if (!giteePassword) { showToast('请先在「主密码」框里输入主密码，再点「🔄 立即同步」。', 'error', 5000); return; }
  const pulled = await giteePull({ silent: false });
  if (!pulled) return;      // 拉取没成功（主密码不对 / 网络）就不推送，免得盖掉云端
  await giteePush({ loud: true });
};

document.getElementById('btnGiteeDisconnect').onclick = () => {
  if (!confirm('断开后：本机不再和云端同步，云端仓库里的文件不动，本机待办一条都不会删。确定断开？')) return;
  clearTimeout(giteePushTimer);
  pendingCloudPull = false;
  rememberSessionPassword('');
  setDevicePassword('', false);
  localStorage.removeItem(GITEE_TOKEN_KEY);
  localStorage.removeItem(GITEE_REPO_KEY);
  localStorage.removeItem(GITEE_LAST_SYNC_KEY);
  ['giteeTokenInput', 'giteePassInput'].forEach(id => { const el = document.getElementById(id); if (el) el.value = ''; });
  const remEl = document.getElementById('giteePassRemember'); if (remEl) remEl.checked = false;
  giteeState = 'idle'; giteeStateMsg = '';
  updateGiteeUI();
  showToast('已断开云端同步，本地待办保留不动。', 'info', 4000);
};

document.getElementById('btnSyncBackup').onclick = () => {
  const local = localStorage.getItem(GITEE_LOCAL_BAK_KEY);
  const cloud = localStorage.getItem(GITEE_CLOUD_BAK_KEY);
  if (!local && !cloud) { showToast('还没有合并前备份（同步合并时才会生成）。', 'info', 3500); return; }
  let data = {};
  try { data = { local: JSON.parse(local || 'null'), cloud: JSON.parse(cloud || 'null') }; } catch (e) {}
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `合并前备份_${todayStr()}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  showToast('已下载合并前备份。', 'info', 3000);
};

// 打开页面时如果还没输入主密码，就直接弹窗让她输一次（不用自己去管理面板找）
function openGiteePassPrompt() {
  const mask = document.getElementById('giteePassPromptMask');
  if (!mask) return;
  const input = document.getElementById('giteePassPromptInput');
  const err = document.getElementById('giteePassPromptErr');
  const remEl = document.getElementById('giteePassPromptRemember');
  if (input) input.value = '';
  if (err) { err.style.display = 'none'; err.textContent = ''; }
  if (remEl) remEl.checked = devicePasswordRemembered();
  mask.style.display = 'flex';
  if (input && input.focus) setTimeout(() => input.focus(), 60);
}
function closeGiteePassPrompt() {
  const mask = document.getElementById('giteePassPromptMask');
  if (mask) mask.style.display = 'none';
}
document.getElementById('btnGiteePassLater').onclick = () => {
  closeGiteePassPrompt();
  updateGiteeUI();     // 状态行会显示「未输入主密码」；本地数据照常保存
};
document.getElementById('btnGiteePassOk').onclick = async () => {
  const input = document.getElementById('giteePassPromptInput');
  const err = document.getElementById('giteePassPromptErr');
  const remEl = document.getElementById('giteePassPromptRemember');
  const v = (input && input.value) || '';
  if (v.length < 8) {
    if (err) { err.textContent = '主密码至少 8 位（就是你连接云端时设的那个）。'; err.style.display = 'block'; }
    return;
  }
  rememberSessionPassword(v);
  setDevicePassword(v, !!(remEl && remEl.checked));
  closeGiteePassPrompt();
  updateGiteeUI();
  const pulled = await giteePull({ silent: false });
  if (pulled) await giteePush({ loud: true });   // 主密码不对时拉取会失败，就不推送，免得盖掉云端
};
document.getElementById('giteePassPromptInput').addEventListener('keydown', e => {
  if (e.key === 'Enter') document.getElementById('btnGiteePassOk').click();
  if (e.key === 'Escape') document.getElementById('btnGiteePassLater').click();
});

function initGiteeUI() {
  const repoEl = document.getElementById('giteeRepoInput');
  if (repoEl && giteeRepo()) repoEl.value = giteeRepo();
  const remEl = document.getElementById('giteePassRemember');
  if (remEl) remEl.checked = devicePasswordRemembered();
  loadSessionPassword();
  updateGiteeUI();
  // 主密码记在本次浏览器会话里：刷新后自动取回并拉取
  if (giteeConnected() && giteePassword) { giteePull({ silent: true }); return; }
  // 已连接但本次还没输过主密码 → 直接弹窗要一次
  if (giteeConnected()) openGiteePassPrompt();
}

/* ================= 附件 ================= */
// 顶部「打开附件文件夹」只有在本地 file:// 且已绑定附件库时才有实际作用：
// 它打开的是浏览器自带的附件库索引列表；在线版（https）列不出本地文件夹，索性不显示这个按钮。
function updateAttachFolderBtn() {
  const btn = document.getElementById('btnOpenAttachFolder');
  if (!btn) return;
  btn.style.display = (location.protocol === 'file:' && attachDirHandle) ? 'inline-block' : 'none';
}
async function initAttachDir() {
  try {
    const db = await openDB();
    const savedHandle = await getHandle(db, ATTACH_DIR_KEY);
    if (savedHandle) attachDirHandle = savedHandle;
  } catch (e) { console.log(e); }
  updateAttachFolderBtn();
}
document.getElementById('btnOpenAttachFolder').addEventListener('click', async () => {
  if (!window.showDirectoryPicker) { alert('当前浏览器不支持目录访问，请使用 Edge 或 Chrome。'); return; }
  try {
    if (!attachDirHandle) {
      attachDirHandle = await window.showDirectoryPicker();
      const db = await openDB();
      await setHandle(db, ATTACH_DIR_KEY, attachDirHandle);
      updateAttachFolderBtn();
      showToast('附件库已设置好，再点一次这个按钮就能看到库里的文件。', 'info', 4000);
      return;
    }
    // 已绑定：直接看库里的文件（本地 file:// 有效）
    if (openAttachFolderList()) return;
    // 在线版等无法列本地目录的情况：退回目录对话框定位
    await window.showDirectoryPicker({ startIn: attachDirHandle });
    showToast('在线版无法列出本地文件夹内容，已在目录对话框中定位到附件库。', 'info', 6000);
  } catch (e) { console.log('用户取消', e); }
});

// 从管理面板绑定附件文件夹
document.getElementById('btnBindAttachDir').addEventListener('click', async () => {
  if (!window.showDirectoryPicker) { alert('当前浏览器不支持目录访问，请使用 Edge 或 Chrome。'); return; }
  try {
    const dirHandle = await window.showDirectoryPicker();
    attachDirHandle = dirHandle;
    const db = await openDB();
    await setHandle(db, ATTACH_DIR_KEY, dirHandle);
    updateAttachFolderBtn();
    showToast(location.protocol === 'file:'
      ? '附件库文件夹设置成功，以后点击右上角按钮即可打开。'
      : '附件库文件夹设置成功。在线版不显示顶部那个按钮，但附件仍会正常复制进这个库里。', 'info', 5000);
  } catch (e) { console.log('用户取消', e); }
});

/* ================= 月度总结保存目录 ================= */
let reportDirHandle = null;

function updateReportDirLabel() {
  const btn = document.getElementById('btnBindReportDir');
  if (!btn) return;
  btn.textContent = reportDirHandle ? `🗂️ 月度总结保存目录：${reportDirHandle.name}（点击更换）` : '🗂️ 设置月度总结保存目录（未设置）';
}
async function initReportDir() {
  try {
    const db = await openDB();
    const savedHandle = await getHandle(db, REPORT_DIR_KEY);
    if (savedHandle) reportDirHandle = savedHandle;
  } catch (e) { console.log(e); }
  updateReportDirLabel();
}
document.getElementById('btnBindReportDir').addEventListener('click', async () => {
  if (!window.showDirectoryPicker) { alert('当前浏览器不支持目录访问，请使用 Edge 或 Chrome。'); return; }
  try {
    const dirHandle = await window.showDirectoryPicker();
    reportDirHandle = dirHandle;
    const db = await openDB();
    await setHandle(db, REPORT_DIR_KEY, dirHandle);
    updateReportDirLabel();
    showToast('月度总结会保存到这个文件夹，同名不覆盖、自动改名。', 'info', 4000);
  } catch (e) { console.log('用户取消', e); }
});

async function ensureDirPermission(dir) {
  if (!dir) return false;
  try {
    const q = await dir.queryPermission({ mode: 'readwrite' });
    if (q === 'granted') return true;
    const r = await dir.requestPermission({ mode: 'readwrite' });
    return r === 'granted';
  } catch (e) { console.log('目录授权检查失败', e); return false; }
}

async function writeSummaryFile(month, content) {
  if (!reportDirHandle) return null;
  if (!(await ensureDirPermission(reportDirHandle))) return null;
  const name = await pickFreeAttachName(reportDirHandle, `月度总结_${month}.txt`);
  const handle = await reportDirHandle.getFileHandle(name, { create: true });
  const writable = await handle.createWritable();
  await writable.write(new Blob([content], { type: 'text/plain;charset=utf-8' }));
  await writable.close();
  return name;
}

/* ================= 绩效考核月度表（按模板生成） ================= */
let perfTemplateHandle = null;
let perfDirHandle = null;

function updatePerfLabels() {
  const tl = document.getElementById('perfTemplateLabel');
  if (tl) tl.textContent = perfTemplateHandle
    ? `模板：${perfTemplateHandle.name}（点上面的按钮可更换）`
    : '模板：未选择（点上面的按钮选一次，以后不用再选）';
  const b = document.getElementById('btnBindPerfDir');
  if (b) b.textContent = perfDirHandle
    ? `🎯 绩效考核保存目录：${perfDirHandle.name}（点击更换）`
    : '🎯 设置绩效考核保存目录（未设置）';
}

async function initPerfHandles() {
  try {
    const db = await openDB();
    const t = await getHandle(db, PERF_TEMPLATE_KEY);
    if (t) perfTemplateHandle = t;
    const d = await getHandle(db, PERF_DIR_KEY);
    if (d) perfDirHandle = d;
  } catch (e) { console.log('读取绩效考核句柄失败', e); }
  updatePerfLabels();
}

document.getElementById('btnBindPerfTemplate').addEventListener('click', async () => {
  if (!window.showOpenFilePicker) { alert('当前浏览器不支持文件访问，请使用 Edge 或 Chrome。'); return; }
  try {
    const [handle] = await window.showOpenFilePicker({
      types: [{ description: 'Excel 工作簿', accept: { 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': ['.xlsx'] } }],
    });
    perfTemplateHandle = handle;
    const db = await openDB();
    await setHandle(db, PERF_TEMPLATE_KEY, handle);
    updatePerfLabels();
    showToast('模板已记住，以后生成绩效表直接用它。', 'info', 4000);
  } catch (e) { console.log('用户取消', e); }
});

document.getElementById('btnBindPerfDir').addEventListener('click', async () => {
  if (!window.showDirectoryPicker) { alert('当前浏览器不支持目录访问，请使用 Edge 或 Chrome。'); return; }
  try {
    const dirHandle = await window.showDirectoryPicker();
    perfDirHandle = dirHandle;
    const db = await openDB();
    await setHandle(db, PERF_DIR_KEY, dirHandle);
    updatePerfLabels();
    showToast('绩效考核表会写进这个文件夹，同名不覆盖、自动改名。', 'info', 4000);
  } catch (e) { console.log('用户取消', e); }
});

function perfCellText(ws, r, c) {
  const cell = ws[XLSX.utils.encode_cell({ r, c })];
  return cell && cell.v != null ? String(cell.v).replace(/\s+/g, ' ').trim() : '';
}

// 读模板：取出「前 N 个月既有写法」作参考 + 最后一块的版式（合并、列宽、行高、空行）作克隆源
async function readPerfTemplate() {
  if (!perfTemplateHandle) throw new Error('还没选绩效考核模板文件：请到【管理 → 数据与备份 → 选择绩效考核模板文件】先选一次。');
  if (typeof XLSX === 'undefined') throw new Error('Excel 组件未加载（可能断网）。请联网后重试。');
  const file = await perfTemplateHandle.getFile();
  const wb = XLSX.read(await file.arrayBuffer(), { type: 'array', cellStyles: true });
  const ws = wb.Sheets[wb.SheetNames[0]];
  const range = XLSX.utils.decode_range(ws['!ref'] || 'A1:L1');

  // 模板的排法：月份标在该块第一行数据里（A 列「1月」），表头在它上面一行；
  // 每块 = 表头 + 5 条工作质量 + 工作数量 + 2 空行 + 综合评价 + 类别/考核人员 + 考核二 + 空行
  const monthRows = [];
  for (let r = range.s.r; r <= range.e.r; r++) {
    const label = perfCellText(ws, r, 0);
    if (/^\d{1,2}月$/.test(label)) monthRows.push({ row: r, label });
  }
  if (!monthRows.length) throw new Error('模板里没找到「1月 / 2月 …」这样的月份行，请确认选的是那份月度绩效量表。');

  const samples = monthRows.map(m => ({
    month: m.label,
    quality: [0, 1, 2, 3, 4].map(k => perfCellText(ws, m.row + k, 6)).filter(Boolean),
    quantity: perfCellText(ws, m.row + 5, 6)
  }));

  // 克隆源 = 第一块（版式最完整：带尾部空行）。块从表头行开始，到下一块的上一行结束
  const blockStart = Math.max(range.s.r, monthRows[0].row - 1);
  const blockEnd = (monthRows.length > 1 && monthRows[1].row - 2 > blockStart) ? monthRows[1].row - 2 : range.e.r;
  const cells = [];
  for (let r = blockStart; r <= blockEnd; r++) {
    for (let c = range.s.c; c <= range.e.c; c++) {
      const cell = ws[XLSX.utils.encode_cell({ r, c })];
      if (cell) cells.push({ r: r - blockStart, c, t: cell.t, v: cell.v });
    }
  }
  const merges = (ws['!merges'] || [])
    .filter(m => m.s.r >= blockStart && m.e.r <= blockEnd)
    .map(m => ({ s: { r: m.s.r - blockStart, c: m.s.c }, e: { r: m.e.r - blockStart, c: m.e.c } }));
  const blockRows = [];
  for (let r = blockStart; r <= blockEnd; r++) {
    const src = (ws['!rows'] || [])[r];
    blockRows.push(src ? JSON.parse(JSON.stringify(src)) : {});
  }

  // 标题行的合并落在块之外，单独取出以便原位保留
  const titleMerges = (ws['!merges'] || [])
    .filter(m => m.e.r < blockStart)
    .map(m => ({ s: { r: m.s.r, c: m.s.c }, e: { r: m.e.r, c: m.e.c } }));

  return {
    sheetName: wb.SheetNames[0],
    months: monthRows.length,
    samples,
    title: perfCellText(ws, 0, 0),
    titleRow: (ws['!rows'] || [])[0] ? JSON.parse(JSON.stringify(ws['!rows'][0])) : { hpt: 42, hpx: 42 },
    titleMerges,
    block: { cells, merges, rows: blockRows, cols: ws['!cols'] || null, height: blockEnd - blockStart + 1 }
  };
}

// 用克隆源 + 12 月的内容，拼出一张只含「12 月」一块的新表（返回 sheet 对象）
function buildPerfSheetData(tpl, monthNum, quality, quantity) {
  const sheet = {};
  const maxRow = tpl.block.height + 1;      // 标题行占第 1 行，块整体下移一行
  const maxCol = tpl.block.cells.reduce((m, x) => Math.max(m, x.c), 0);

  // 第 1 行：大标题
  if (tpl.title) sheet.A1 = { t: 's', v: tpl.title };

  tpl.block.cells.forEach(x => {
    const addr = XLSX.utils.encode_cell({ r: x.r + 1, c: x.c });
    sheet[addr] = x.v === undefined ? { t: 's', v: '' } : { t: x.t || 's', v: x.v };
  });
  // 月份标签在块的第一行数据里（表头行的 A 列是「月份」二字，不能动）
  sheet[XLSX.utils.encode_cell({ r: 2, c: 0 })] = { t: 's', v: `${monthNum}月` };
  for (let i = 0; i < 5; i++) {
    const addr = XLSX.utils.encode_cell({ r: i + 2, c: 6 });
    sheet[addr] = { t: 's', v: quality[i] ? `${i + 1}.${String(quality[i]).replace(/^\s*\d+\s*[.、]\s*/, '')}` : '' };
  }
  sheet[XLSX.utils.encode_cell({ r: 7, c: 6 })] = { t: 's', v: quantity || '' };

  sheet['!ref'] = `A1:${XLSX.utils.encode_col(maxCol)}${maxRow}`;
  // 标题行的合并原位保留，块内的合并整体下移一行
  sheet['!merges'] = (tpl.titleMerges || []).map(m => ({ s: { r: m.s.r, c: m.s.c }, e: { r: m.e.r, c: m.e.c } }))
    .concat(tpl.block.merges.map(m => ({ s: { r: m.s.r + 1, c: m.s.c }, e: { r: m.e.r + 1, c: m.e.c } })));
  if (tpl.block.cols) sheet['!cols'] = tpl.block.cols;
  sheet['!rows'] = [tpl.titleRow].concat(tpl.block.rows);

  return sheet;
}

// 拼表并序列化成 xlsx 字节
function buildPerfSheet(tpl, monthNum, quality, quantity) {
  const sheet = buildPerfSheetData(tpl, monthNum, quality, quantity);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, sheet, `${monthNum}月`);
  return XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
}

async function writePerfFile(fileName, arrayBuffer) {
  if (!perfDirHandle) return null;
  if (!(await ensureDirPermission(perfDirHandle))) return null;
  const name = await pickFreeAttachName(perfDirHandle, fileName);
  const handle = await perfDirHandle.getFileHandle(name, { create: true });
  const writable = await handle.createWritable();
  await writable.write(new Blob([arrayBuffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
  await writable.close();
  return name;
}

/* ---------- 绩效考核弹窗：生成 → 可改 → 写入 ---------- */
const perfMask = document.getElementById('perfMask');
perfMask.addEventListener('click', e => { if (e.target === perfMask) perfMask.style.display = 'none'; });
let perfTplCache = null;     // 本次生成用的模板信息（含克隆源）
let perfMonthCache = '';     // 本次生成的月份，如 2026-12

function renderPerfQuality(list) {
  const box = document.getElementById('perfQualityList');
  box.innerHTML = '';
  (list || []).forEach(text => {
    const row = document.createElement('div');
    row.style.cssText = 'display:flex; gap:6px; align-items:flex-start; margin-bottom:6px;';
    const ta = document.createElement('textarea');
    ta.rows = 2; ta.value = text; ta.className = 'perf-q';
    ta.style.cssText = 'flex:1; padding:6px 8px; font-size:13px; border:1px solid #b8cdf5; border-radius:6px; font-family:inherit;';
    row.appendChild(ta);
    box.appendChild(row);
  });
}
function collectPerfQuality() {
  return Array.from(document.querySelectorAll('#perfQualityList textarea')).map(el => String(el.value || '').trim());
}

document.getElementById('btnPerfSheet').addEventListener('click', () => {
  const months = new Set(records.map(r => String(r.created || '').slice(0, 7)).filter(m => m));
  months.add(todayStr().slice(0, 7));
  const list = Array.from(months).sort().reverse();
  document.getElementById('perfMonth').innerHTML = list.map(m => `<option value="${m}">${m.replace('-', '年')}月</option>`).join('');
  document.getElementById('perfResultArea').style.display = 'none';
  document.getElementById('perfFileName').textContent = '';
  perfMask.style.display = 'flex';
});
document.getElementById('btnClosePerf').addEventListener('click', () => { perfMask.style.display = 'none'; });

document.getElementById('btnGeneratePerf').addEventListener('click', async () => {
  const btn = document.getElementById('btnGeneratePerf');
  const targetMonth = document.getElementById('perfMonth').value;
  const monthNum = Number(targetMonth.split('-')[1]);
  const doneRecords = records.filter(r => String(r.created || '').startsWith(targetMonth) && r.progress === STATUS_DONE);
  if (!doneRecords.length) { alert(`「${targetMonth}」没有进度为「${STATUS_DONE}」的记录，绩效考核表没有素材。先把这个月做完的事标成「${STATUS_DONE}」再来生成。`); return; }

  btn.textContent = '生成中...'; btn.disabled = true;
  try {
    const tpl = await readPerfTemplate();
    perfTplCache = tpl;
    perfMonthCache = targetMonth;

    const sampleText = tpl.samples.map(s =>
      `${s.month} 工作质量：\n${s.quality.map((q, i) => `${i + 1}.${q}`).join('\n')}\n${s.month} 工作数量：${s.quantity || '（空）'}`
    ).join('\n\n');

    const material = JSON.stringify(doneRecords.map(r => ({ 类型: r.category || '', 内容: r.title, 备注: r.remark || '' })));

    const r1 = redactText(sampleText);
    const r2 = redactText(material);
    const prompt = `你是帮她写月度绩效考核表的助手。下面有两份材料：
【材料一】她本人今年前几个月考核表里「工作质量」「工作数量」的既有写法，用来学习口径、措辞和用词习惯。
【材料二】她 ${monthNum} 月工作记录里进度为「已完成」的事项（这是本月素材）。
请据此写出 ${monthNum} 月的考核表内容，只返回 JSON 对象（不要 markdown 代码块、不要解释文字）：
{
  "quality": ["5 条，每条一句话，模仿材料一的写法（不加编号前缀、不要出现 1. 2. 这类序号）"],
  "quantity": "按材料一的写法写一段工作数量：1~3 句，用「1.… 2.…」编号；只写材料二里的工作量信息，材料二没写具体数量就不要编数字"
}
【硬性要求】
1. quality 必须正好 5 条。材料二不足 5 条时，把相近的事项合并、或从不同角度描述同一件事，不得编造材料二里没有的工作。
2. 用词尽量贴近材料一（如「以旧换新」「资金划付」「审计」「商务局」「银联」「总公司」「技术部」等），写成事项陈述口吻，不要用「本人」「我」。
3. 材料里的 [[N1]]、[[P1]] 这类代号必须原样保留，不要改写、不要翻译。
4. 不要输出日期、金额以外的分析或评价，只写做了什么。

【材料一】既有写法：
${r1.text}

【材料二】${monthNum} 月已完成事项：
${r2.text}`;

    const data = await callAiJson(prompt);
    const quality = (Array.isArray(data.quality) ? data.quality : []).slice(0, 5)
      .map(t => restoreText(String(t == null ? '' : t).replace(/^\s*\d+\s*[.、]\s*/, ''), r1.map).text.trim());
    while (quality.length < 5) quality.push('');
    const quantity = restoreText(String(data.quantity || ''), r2.map).text.trim();

    renderPerfQuality(quality);
    document.getElementById('perfQuantity').value = quantity;
    document.getElementById('perfResultArea').style.display = 'block';
    document.getElementById('perfFileName').textContent = `${tpl.sheetName} 版式 → ${monthNum}月 · 共 ${tpl.months} 个月的写法作参考 · 素材 ${doneRecords.length} 条`;
    showToast('生成好了，检查一下再点「写入绩效表」。', 'info', 4000);
  } catch (e) {
    alert('生成绩效表没成功：\n' + e.message);
  } finally {
    btn.textContent = '开始生成'; btn.disabled = false;
  }
});

document.getElementById('btnWritePerf').addEventListener('click', async () => {
  if (!perfTplCache) { alert('请先生成内容。'); return; }
  const btn = document.getElementById('btnWritePerf');
  btn.textContent = '写入中...'; btn.disabled = true;
  try {
    const quality = collectPerfQuality();
    if (!quality.filter(Boolean).length) { alert('5 条工作质量都是空的，没有内容可写。'); return; }
    const quantity = document.getElementById('perfQuantity').value.trim();
    const monthNum = Number(perfMonthCache.split('-')[1]);
    const buf = buildPerfSheet(perfTplCache, monthNum, quality, quantity);
    const ym = perfMonthCache.replace('-', '年') + '月';
    const savedName = await writePerfFile(`附件3：月度绩效量表-${ym}.xlsx`, buf);
    if (savedName) {
      showToast(`已写入「${perfDirHandle.name}」：${savedName}`, 'info', 6000);
    } else if (!perfDirHandle) {
      alert('还没设置绩效考核保存目录。请到【管理 → 数据与备份 → 设置绩效考核保存目录】选一个文件夹再点写入。');
    } else {
      alert('写入失败（可能没给授权）。请重新设置绩效考核保存目录后再试。');
    }
  } catch (e) {
    alert('写入失败：' + e.message);
  } finally {
    btn.textContent = '写入绩效表'; btn.disabled = false;
  }
});

function readFileAsDataURL(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = e => resolve(e.target.result);
    reader.onerror = () => reject(new Error('读取文件失败'));
    reader.readAsDataURL(file);
  });
}

// 图片压缩：小图保留原样，大图缩到 1600px 内，避免撑爆 localStorage
async function compressImage(file, maxDim = 1600, quality = 0.85) {
  const original = await readFileAsDataURL(file);
  if (!file.type || !file.type.startsWith('image/')) return original;
  if (file.size && file.size <= 200 * 1024) return original;
  try {
    const url = URL.createObjectURL(file);
    const img = await new Promise((resolve, reject) => {
      const im = new Image();
      im.onload = () => resolve(im);
      im.onerror = () => reject(new Error('图片无法解析'));
      im.src = url;
    });
    const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
    const w = Math.max(1, Math.round(img.width * scale));
    const h = Math.max(1, Math.round(img.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w; canvas.height = h;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);
    URL.revokeObjectURL(url);
    const dataUrl = canvas.toDataURL('image/jpeg', quality);
    return dataUrl.length < original.length ? dataUrl : original;
  } catch (e) {
    console.log('图片压缩失败，使用原图', e);
    return original;
  }
}

/* ================= 附件库（复制进已授权的目录） ================= */
const ATTACH_LIMIT_BYTES = 100 * 1024 * 1024;

function safeAttachName(name) {
  const cleaned = String(name || '附件').replace(/[\\/:*?"<>|]/g, '_').trim();
  return cleaned || '附件';
}
function splitAttachExt(name) {
  const idx = name.lastIndexOf('.');
  if (idx <= 0) return { base: name, ext: '' };
  return { base: name.slice(0, idx), ext: name.slice(idx) };
}
async function attachNameExists(dir, name) {
  try { await dir.getFileHandle(name); return true; } catch (e) { return false; }
}
// 重名不覆盖：自动改成 xxx(2).xlsx、xxx(3).xlsx
async function pickFreeAttachName(dir, desired) {
  const clean = safeAttachName(desired);
  if (!(await attachNameExists(dir, clean))) return clean;
  const { base, ext } = splitAttachExt(clean);
  for (let i = 2; i < 200; i++) {
    const candidate = `${base}(${i})${ext}`;
    if (!(await attachNameExists(dir, candidate))) return candidate;
  }
  return `${base}(${Date.now()})${ext}`;
}
async function ensureAttachDirPermission() {
  if (!attachDirHandle) return false;
  try {
    const q = await attachDirHandle.queryPermission({ mode: 'readwrite' });
    if (q === 'granted') return true;
    const r = await attachDirHandle.requestPermission({ mode: 'readwrite' });
    return r === 'granted';
  } catch (e) { console.log('附件库授权检查失败', e); return false; }
}
async function copyFileIntoAttachDir(file) {
  const name = await pickFreeAttachName(attachDirHandle, file.name);
  const handle = await attachDirHandle.getFileHandle(name, { create: true });
  const writable = await handle.createWritable();
  await writable.write(file);
  await writable.close();
  return name;
}

async function handleFileInsert(file, isImage) {
  try {
    if (file.size > ATTACH_LIMIT_BYTES) {
      const mb = (file.size / 1024 / 1024).toFixed(1);
      if (!confirm(`这个文件有 ${mb}MB，复制进附件库时浏览器可能卡一会儿。继续吗？`)) return;
    }
    let storedName = '';
    if (await ensureAttachDirPermission()) {
      try {
        storedName = await copyFileIntoAttachDir(file);
      } catch (e) {
        console.log('复制进附件库失败', e);
        showToast('复制进附件库失败：' + (e.message || e), 'error', 6000);
      }
    }
    if (isImage) {
      const dataUrl = await compressImage(file);
      currentAttachments.push({ name: storedName || file.name, originalName: file.name, isImage: true, base64: dataUrl, stored: !!storedName, size: file.size });
    } else {
      if (!storedName) {
        showToast('还没设置附件库文件夹，这个文件没有复制。请到【管理 → 数据与备份 → 设置附件库文件夹】授权目录后重试。', 'error', 7000);
        return;
      }
      currentAttachments.push({ name: storedName, originalName: file.name, isImage: false, base64: '', stored: true, size: file.size });
    }
    renderAttachmentList();
    scheduleDraftSave();
    if (storedName) showToast(`已复制到附件库：${storedName}`, 'info', 4000);
  } catch (e) {
    showToast('读取附件失败：' + (e.message || e), 'error', 5000);
  }
}
document.getElementById('btnAddImage').addEventListener('click', () => {
  const input = document.createElement('input'); input.type = 'file'; input.accept = 'image/*';
  input.onchange = (e) => { if (e.target.files[0]) handleFileInsert(e.target.files[0], true); };
  input.click();
});
document.getElementById('btnAddFile').addEventListener('click', () => {
  const input = document.createElement('input'); input.type = 'file';
  input.onchange = (e) => { if (e.target.files[0]) handleFileInsert(e.target.files[0], false); };
  input.click();
});
function renderAttachmentList() {
  const list = document.getElementById('attachmentList');
  if (!list) return;
  list.innerHTML = currentAttachments.map((att, idx) => {
    const label = escapeHtml(att.originalName || att.name || '');
    const storedTip = att.stored ? `已存入附件库：${escapeHtml(att.name || '')}` : '尚未存入附件库';
    return `
    <div class="attachment-item" title="${storedTip}">
      ${att.isImage && att.base64 ? `<img src="${att.base64}" />` : `<div class="file-icon">📎</div><div class="file-name" title="${storedTip}">${label}${att.stored ? ' ✓' : ''}</div>`}
      <button type="button" class="btn-del-attach" data-att-del="${idx}" title="只从这条记录移除，不删除附件库里的文件">×</button>
    </div>`;
  }).join('');
  list.querySelectorAll('[data-att-del]').forEach(btn => {
    btn.onclick = () => {
      const removed = currentAttachments.splice(parseInt(btn.dataset.attDel), 1)[0];
      renderAttachmentList();
      scheduleDraftSave();
      if (removed && removed.stored) showToast('已从记录中移除，附件库里的文件没有删除。', 'info', 5000);
    };
  });
}

/* ================= 工具函数 ================= */
function getDefaultDueDate() { const d = new Date(); d.setDate(d.getDate() + 3); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }
function fmt(s) { return s ? String(s).slice(0, 10) : ''; }
function escapeHtml(s) {
  if (s == null) return '';
  return String(s).replace(/[&<>"']/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
}
function autoGrow(el) {
  el.style.height = 'auto'; el.style.height = el.scrollHeight + 'px';
  el.addEventListener('input', () => { el.style.height = 'auto'; el.style.height = el.scrollHeight + 'px'; });
}
function firstOf(arr) { return arr && arr.length ? arr[0] : ''; }
function fillSelect(el, list, selected) {
  el.innerHTML = list.map(o => `<option value="${escapeHtml(o)}"${o === selected ? ' selected' : ''}>${escapeHtml(o)}</option>`).join('');
}
function dueEndTime(due) {
  if (!due) return null;
  const parts = String(due).slice(0, 10).split('-');
  if (parts.length !== 3) return null;
  return new Date(+parts[0], +parts[1] - 1, +parts[2], 23, 59, 59, 999).getTime();
}
function dueState(r) {
  if (!r.due || r.progress === STATUS_DONE) return '';
  const end = dueEndTime(r.due);
  if (end === null) return '';
  const diff = end - Date.now();
  if (diff < 0) return 'overdue';
  if (diff <= 24 * 3600 * 1000) return 'soon';
  return '';
}

/* ================= 核心：打开附件 ================= */
const ATTACH_PREVIEW_EXT = /\.(png|jpg|jpeg|gif|webp|bmp|svg|pdf)$/i;
const ATTACH_TEXT_EXT = /\.(txt|md|csv|log|json|xml|ini|bat|ps1|py|js|css|html)$/i;

function openBlobUrl(blob) {
  const url = URL.createObjectURL(blob);
  const w = window.open(url, '_blank');
  if (!w) {
    URL.revokeObjectURL(url);
    showToast('浏览器拦截了新标签，请允许本页面打开弹窗后再试。', 'error', 6000);
    return false;
  }
  setTimeout(() => URL.revokeObjectURL(url), 300000);
  return true;
}

// 文本类：先按 UTF-8 严格解码，失败再按 GBK（记事本默认编码）解，避免中文乱码
async function openTextPreview(file, fileName) {
  try {
    const buf = await file.arrayBuffer();
    let text = '';
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(buf);
    } catch (e) {
      try { text = new TextDecoder('gbk').decode(buf); }
      catch (e2) { text = new TextDecoder().decode(buf); }
    }
    const page = '<!doctype html><meta charset="utf-8"><title>' + escapeHtml(fileName) + '</title>'
      + '<body style="margin:0"><pre style="white-space:pre-wrap;word-break:break-word;font:14px/1.7 Consolas,\'Microsoft YaHei\',monospace;padding:16px;margin:0;">'
      + escapeHtml(text) + '</pre></body>';
    return openBlobUrl(new Blob([page], { type: 'text/html;charset=utf-8' }));
  } catch (e) {
    console.log('文本预览失败', e);
    return false;
  }
}

async function openPreviewFromDataUrl(dataUrl) {
  try {
    const blob = await (await fetch(dataUrl)).blob();
    return openBlobUrl(blob);
  } catch (e) { console.log('预览内嵌图片失败', e); return false; }
}

// 本地方案：在新标签打开附件库文件夹的索引列表（浏览器无法启动资源管理器）
function attachFolderListUrl() {
  if (location.protocol !== 'file:' || !attachDirHandle) return null;
  return encodeURI(attachDirHandle.name) + '/';
}

function openAttachFolderList(fileName) {
  const url = attachFolderListUrl();
  if (!url) return false;
  const w = window.open(url, '_blank');
  if (!w) return false;
  if (fileName) showToast(`已打开附件库文件夹列表，在列表里点「${fileName}」即可打开。`, 'info', 7000);
  else showToast('已打开附件库文件夹列表。若列表为空或报错，请到【管理 → 数据与备份】重新设置附件库文件夹。', 'info', 8000);
  return true;
}

async function openAttachment(fileName, stored, isImage, recId) {
  if (!fileName) return;
  if (stored) {
    if (await ensureAttachDirPermission()) {
      try {
        const handle = await attachDirHandle.getFileHandle(fileName);
        const file = await handle.getFile();
        if (ATTACH_TEXT_EXT.test(fileName)) {
          if (await openTextPreview(file, fileName)) { showToast(`已打开预览：${fileName}`, 'info', 3000); return; }
        } else if (isImage || ATTACH_PREVIEW_EXT.test(fileName)) {
          if (openBlobUrl(file)) showToast(`已打开预览：${fileName}`, 'info', 3000);
          return;
        }
        if (openAttachFolderList(fileName)) return;
        showToast(location.protocol === 'file:'
          ? '这个类型浏览器无法直接预览。请点右上角【📁 打开附件文件夹】，在列表里点它打开。'
          : '这个类型浏览器无法直接预览。请在电脑上用资源管理器打开附件库文件夹，双击这个文件查看。', 'error', 7000);
        return;
      } catch (e) { console.log('从附件库取文件失败', e); }
    }
    showToast('附件库需要重新授权：请到【管理 → 数据与备份 → 设置附件库文件夹】再点一次，然后重试。', 'error', 7000);
    return;
  }
  // 老记录：图片还内嵌在数据里，直接预览；其余只能复制文件名
  if (isImage && recId) {
    const rec = records.find(r => r.id === recId);
    const att = rec && (rec.attachments || []).find(a => (a.name || a.originalName) === fileName);
    if (att && att.base64 && await openPreviewFromDataUrl(att.base64)) return;
  }
  await openLocalAttachment(fileName);
}

async function openLocalAttachment(fileName) {
  if (!fileName) return;
  const canList = location.protocol === 'file:' && !!attachDirHandle;
  try {
    await navigator.clipboard.writeText(fileName);
    alert(canList
      ? `文件名已复制：\n${fileName}\n\n请点击网页右上角的【📁 打开附件文件夹】按钮，在搜索框粘贴（Ctrl+V）即可快速找到文件。`
      : `文件名已复制：\n${fileName}\n\n请在电脑上用资源管理器打开附件库文件夹，粘贴（Ctrl+V）或按名称找到这个文件。`);
  } catch (err) { alert('复制文件名失败，请前往附件库手动寻找。'); }
}

/* ================= AI 功能核心 ================= */
const AI_TIMEOUT_MS = 60000;
let polishOriginalText = null;

// 把「下周五 / 月底前」这类相对说法换算成具体日期（基准=录入当天）。返回 YYYY-MM-DD 或 null
const DUE_WEEKDAY = { '一': 1, '二': 2, '三': 3, '四': 4, '五': 5, '六': 6, '日': 7, '天': 7, '1': 1, '2': 2, '3': 3, '4': 4, '5': 5, '6': 6, '7': 7 };
function localDueFromText(text, base) {
  const s = String(text || '');
  const b = base || new Date();
  const ymd = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const lastDay = (y, m0) => new Date(y, m0 + 1, 0);   // m0: 0 起月份
  // 下个月月底前 / 下月月底 → 下个月最后一天（写在「月底」前面，「下个月月底」不含连着的「下个月底」）
  if (/下个?月/.test(s) && /底|末/.test(s)) return ymd(lastDay(b.getFullYear(), b.getMonth() + 1));
  // 月底前 / 本月底前 / 这个月底前 → 录入当月最后一天
  if (/月底|月末/.test(s)) return ymd(lastDay(b.getFullYear(), b.getMonth()));
  // 下周五 / 下个星期三 / 下礼拜5 → 下一周的同一天（按周一为一周起点）
  const nextWd = s.match(/下(?:个)?(?:周|星期|礼拜)\s*([一二三四五六日天1-7])/);
  if (nextWd && DUE_WEEKDAY[nextWd[1]]) return ymd(nextIsoWeekWeekday(b, DUE_WEEKDAY[nextWd[1]]));
  // 本周五 / 这周五 → 本 ISO 周的同一天；这天已经过了就顺延到下周同一天
  const thisWd = s.match(/(?:本|这|这个)(?:周|星期|礼拜)\s*([一二三四五六日天1-7])/);
  if (thisWd && DUE_WEEKDAY[thisWd[1]]) {
    const today = new Date(b.getFullYear(), b.getMonth(), b.getDate());
    const target = thisIsoWeekWeekday(b, DUE_WEEKDAY[thisWd[1]]);
    return ymd(target < today ? nextIsoWeekWeekday(b, DUE_WEEKDAY[thisWd[1]]) : target);
  }
  return null;
}
function isoWeekMonday(base) {
  const d = new Date(base.getFullYear(), base.getMonth(), base.getDate());
  const iso = d.getDay() === 0 ? 7 : d.getDay();   // JS: 0=周日 … 6=周六
  const monday = new Date(d); monday.setDate(d.getDate() - (iso - 1));
  return monday;
}
function thisIsoWeekWeekday(base, isoWeekday) {   // isoWeekday: 1=周一 … 7=周日
  const target = isoWeekMonday(base);
  target.setDate(target.getDate() + (isoWeekday - 1));
  return target;
}
function nextIsoWeekWeekday(base, isoWeekday) {
  const target = isoWeekMonday(base);
  target.setDate(target.getDate() + 7 + (isoWeekday - 1));
  return target;
}

/* ---------- 本地脱敏：发出去之前把号码与人名换成代号 ---------- */
function redactText(text) {
  const map = new Map();
  const seen = new Map();
  let n = 0;
  const tokenFor = (orig, kind) => {
    if (seen.has(orig)) return seen.get(orig);
    const token = `[[${kind}${++n}]]`;
    seen.set(orig, token);
    map.set(token, orig);
    return token;
  };
  let out = String(text == null ? '' : text);

  // 1) 名单里的人名 / 单位（长的先换，避免短词把长词切断）
  getRedactNames().sort((a, b) => b.length - a.length).forEach(name => {
    if (name.length < 2 || !out.includes(name)) return;
    out = out.split(name).join(tokenFor(name, 'N'));
  });
  // 2) 身份证 / 银行卡 / 订单号等 12 位以上连续数字（先做，避免被号码规则切碎）
  out = out.replace(/\d{12,}[Xx]?/g, m => tokenFor(m, 'P'));
  // 3) 手机号（含 138 1234 5678 这种带空格 / 横线的写法）
  out = out.replace(/1[3-9]\d(?:[\s\-]?\d{4}){2}/g, m => tokenFor(m, 'P'));
  // 4) 带区号的固定电话
  out = out.replace(/0\d{2,3}[\s\-]?\d{7,8}/g, m => tokenFor(m, 'P'));

  return { text: out, map };
}

// 把 AI 返回内容里的代号换回真值；返回 missing = 没能还原的唯一代号个数
function restoreText(text, map) {
  const out = String(text == null ? '' : text);
  const missingKeys = new Set();
  const restored = out.replace(/\[\[\s*([A-Za-z]?)\s*([0-9]+)\s*\]\]/g, (m, kind, num) => {
    const key = `[[${String(kind || '').toUpperCase()}${num}]]`;
    if (map && map.has(key)) return map.get(key);
    missingKeys.add(key);
    return m;
  });
  return { text: restored, missing: missingKeys.size };
}

async function callDeepSeek(promptText, maxTokens = 2000) {
  const apiKey = localStorage.getItem(API_KEY_STORAGE);
  if (!apiKey) throw new Error('还没有填 API Key：请到【管理 → AI 设置】填写后再用 AI 功能。');

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), AI_TIMEOUT_MS);
  try {
    const res = await fetch('https://api.deepseek.com/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${apiKey}` },
      body: JSON.stringify({ model: "deepseek-chat", messages: [{ role: "user", content: promptText }], temperature: 0.3, max_tokens: maxTokens, stream: false }),
      signal: ctrl.signal
    });
    if (!res.ok) {
      let msg = `请求失败（${res.status}）`;
      if (res.status === 401) msg = 'API Key 无效，请到【管理 → AI 设置】重新填写。';
      else if (res.status === 402) msg = 'DeepSeek 账户余额不足。';
      else if (res.status === 429) msg = '请求过于频繁，请稍后再试。';
      throw new Error(msg);
    }
    let data;
    try { data = await res.json(); } catch (e) { throw new Error('AI 返回的内容读不出来，请重试一次。'); }
    const content = data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
    if (!content) throw new Error('AI 没有返回内容，请重试一次。');
    return String(content).trim();
  } catch (err) {
    if (err && err.name === 'AbortError') throw new Error(`等了 ${Math.round(AI_TIMEOUT_MS / 1000)} 秒还没响应，已自动停下。请检查网络后重试。`);
    if (err instanceof TypeError) throw new Error('连不上 DeepSeek 服务器（断网或网络被拦截）。这只是 AI 功能不可用，你手工记录的保存不受影响。');
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

// AI 返回的 JSON 常带 markdown 尾巴，这里做一层容错
function parseAiJson(raw) {
  const s = String(raw || '').replace(/```json/gi, '').replace(/```/g, '').trim();
  try { return JSON.parse(s); } catch (e) { /* 继续尝试截取花括号 */ }
  const start = s.indexOf('{'), end = s.lastIndexOf('}');
  if (start >= 0 && end > start) {
    try { return JSON.parse(s.slice(start, end + 1)); } catch (e) { /* 落到下面抛错 */ }
  }
  throw new Error('AI 返回的不是能用的 JSON，请重试一次（也可以把这段文字拆短一点再解析）。');
}

// 解析 JSON，失败了自动重试一次（只多花一次请求，不改任何已有内容）
async function callAiJson(prompt) {
  const first = await callDeepSeek(prompt);
  try {
    return parseAiJson(first);
  } catch (e) {
    showToast('AI 第一次没按格式返回，正在自动重试一次…', 'info', 3000);
    const second = await callDeepSeek(prompt + '\n\n【再次提醒】只输出 JSON 对象本身，不要任何解释文字、不要 markdown 代码块。');
    return parseAiJson(second);
  }
}

function renderAiSubtaskDrafts(list) {
  const box = document.getElementById('aiSubtaskList');
  const area = document.getElementById('aiSubtaskArea');
  box.innerHTML = '';
  (list || []).forEach((text, i) => {
    const row = document.createElement('div');
    row.style.cssText = 'display:flex; gap:6px; align-items:center; margin-bottom:6px;';
    const no = document.createElement('span');
    no.className = 'st-no'; no.textContent = (i + 1) + '.';
    const input = document.createElement('input');
    input.type = 'text'; input.value = text; input.className = 'inline-input';
    input.style.cssText = 'flex:1; padding:5px 8px; font-size:13px;';
    const del = document.createElement('button');
    del.type = 'button'; del.textContent = '×'; del.className = 'btn danger';
    del.style.cssText = 'border:none; padding:2px 8px;';
    del.onclick = () => { row.remove(); if (!box.children.length) area.style.display = 'none'; scheduleDraftSave(); };
    row.appendChild(no); row.appendChild(input); row.appendChild(del);
    box.appendChild(row);
  });
  area.style.display = box.children.length ? 'block' : 'none';
}

// AI 解析：文字只出对比，分类等直接填表单
document.getElementById('btnAiParseForm').addEventListener('click', async () => {
  const titleEl = document.getElementById('fTitle');
  const raw = titleEl.value.trim();
  if (!raw) { alert('请先在「工作内容」里写下要整理的文字。'); return; }
  const btn = document.getElementById('btnAiParseForm');
  btn.textContent = '解析中...'; btn.disabled = true;

  const availableCategories = options.category.join('、');
  const r = redactText(raw);
  const styleHint = getPrompt('polish').trim();
  const styleHintSub = getPrompt('subtask').trim();
  const styleHintRemark = getPrompt('remark').trim();
  const prompt = `你是工作记录整理助手。请从下面这段口语化文字里提取信息，只返回 JSON 对象（不要 markdown 代码块、不要任何解释文字）：
{
  "title": "把这段文字改写成正式的书面工作记录，保持原意；不得丢掉日期、单据号、金额、渠道名、人名；[[N1]]、[[P1]] 这类代号必须原样保留，不要翻译、不要改写",
  "category": "只能从这些工作类型里选一个最匹配的：${availableCategories}",
  "priority": "只能是「紧急」或「一般」。只有原文出现紧急、抓紧、着急、催、马上、立刻、今天就办这类字样才填「紧急」，其余一律填「一般」",
  "due": "只填原文明确写出的具体年月日，格式 YYYY-MM-DD（例如 2025-12-24、12月24日→2025-12-24）；「下周几（下周三 / 下周五等）/ 本周几 / 月底前」这类说法程序会在本地换算，你这里也填 null；其它模糊说法（尽快 / 过两天 / 下周内）一律填 null",
  "remark": "把原文里除工作内容以外的补充信息整理到这里；没有就填空字符串（具体写法见【备注整理风格】）",
  "subtasks": ["把原文里写出的步骤拆成子任务；没有就返回空数组（拆分粗细与口吻见【子任务拆解风格】）"]
}
${styleHint ? `\n【文字改写风格参考（只用于 title 字段的风格，不影响 JSON 结构，仍必须只返回 JSON）】\n${styleHint}\n` : ''}
${styleHintSub ? `\n【子任务拆解风格（只用于 subtasks 字段，不影响 JSON 结构，仍必须只返回 JSON）】\n${styleHintSub}\n` : ''}
${styleHintRemark ? `\n【备注整理风格（只用于 remark 字段，且只在备注为空时才采用，不影响 JSON 结构）】\n${styleHintRemark}\n` : ''}
待整理文字：
${r.text}`;

  try {
    const data = await callAiJson(prompt);

    // 分类 / 紧急 / 截止 / 备注 / 子任务：直接填表单
    if (data.category && options.category.includes(String(data.category))) {
      document.getElementById('fCategory').value = String(data.category);
    }
    const wanted = String(data.priority || '').includes('紧急') ? '紧急' : '一般';
    document.getElementById('fPriority').value = options.priority.includes(wanted) ? wanted : firstOf(options.priority);

    const localDue = localDueFromText(raw);
    const dueVal = String(data.due || '').trim();
    if (localDue) {
      document.getElementById('fDue').value = localDue;
    } else if (/^\d{4}-\d{2}-\d{2}$/.test(dueVal) && !isNaN(new Date(dueVal + 'T00:00:00'))) {
      document.getElementById('fDue').value = dueVal;
    }

    const remarkEl = document.getElementById('fRemark');
    if (String(remarkEl.value || '').trim() === '' && data.remark) {
      remarkEl.value = restoreText(data.remark, r.map).text.trim();
    }

    const subs = Array.isArray(data.subtasks) ? data.subtasks : [];
    const subLines = subs
      .map(t => restoreText(String(t == null ? '' : t).replace(/^\s*[-•·*]?\s*/, ''), r.map).text.trim())
      .filter(Boolean);
    if (subLines.length) renderAiSubtaskDrafts(subLines);

    // 文字：只出对比，点「用润色后」才会改表单
    const title = String(data.title || '').trim();
    const rt = restoreText(title, r.map);
    if (!title) {
      showToast('AI 没有返回改写后的文字，分类等信息已经填好了。', 'error', 6000);
    } else if (rt.missing) {
      alert(`AI 把 ${rt.missing} 个代号弄丢了，没法安全换回真名或号码，所以这次不改动你的原文。\n分类等信息已经填好，文字请手工处理。`);
    } else {
      document.getElementById('polishOriginal').value = raw;
      document.getElementById('polishResult').value = rt.text;
      document.getElementById('polishMask').style.display = 'flex';
    }
    scheduleDraftSave();
  } catch (e) {
    alert('AI 解析没成功：\n' + e.message + '\n\n你的原文没有被改动，可以重试或直接手工填。');
  } finally {
    btn.textContent = '✨ AI 解析'; btn.disabled = false;
  }
});

document.getElementById('btnPolishApply').onclick = () => {
  const before = document.getElementById('polishOriginal').value;
  const after = document.getElementById('polishResult').value.trim();
  if (!after) { showToast('结果是空的，没有替换。', 'error', 3000); return; }
  document.getElementById('fTitle').value = after;
  polishOriginalText = before;
  document.getElementById('btnPolishUndo').style.display = 'inline-block';
  document.getElementById('polishMask').style.display = 'none';
  showToast('已采用改写后的文字，点「↩ 还原原文」可以退回。', 'info', 4000);
  scheduleDraftSave();
};
document.getElementById('btnClosePolish').onclick = () => {
  document.getElementById('polishMask').style.display = 'none';
  showToast('已保留你原来的文字，分类等信息不变。', 'info', 3000);
};
document.getElementById('polishMask').addEventListener('click', e => {
  if (e.target.id === 'polishMask') {
    document.getElementById('polishMask').style.display = 'none';
    showToast('已保留你原来的文字，分类等信息不变。', 'info', 3000);
  }
});
document.getElementById('btnPolishUndo').onclick = () => {
  if (polishOriginalText == null) return;
  document.getElementById('fTitle').value = polishOriginalText;
  polishOriginalText = null;
  document.getElementById('btnPolishUndo').style.display = 'none';
  showToast('已还原为改写前的内容。', 'info', 2500);
  scheduleDraftSave();
};
document.getElementById('btnClearAiSubtasks').onclick = () => { renderAiSubtaskDrafts([]); scheduleDraftSave(); };

// AI 月度总结
const summaryMask = document.getElementById('aiSummaryMask');
document.getElementById('btnMonthlySummary').addEventListener('click', () => {
  const months = new Set(records.map(r => String(r.created || '').slice(0, 7)).filter(m => m));
  months.add(todayStr().slice(0, 7));
  document.getElementById('summaryMonth').innerHTML = Array.from(months).sort().reverse().map(m => `<option value="${m}">${m.replace('-', '年')}月</option>`).join('');
  document.getElementById('summaryResultArea').style.display = 'none';
  summaryMask.style.display = 'flex';
});
document.getElementById('btnCloseSummary').addEventListener('click', () => summaryMask.style.display = 'none');
document.getElementById('btnGenerateSummary').addEventListener('click', async () => {
  const targetMonth = document.getElementById('summaryMonth').value;
  const targetRecords = records.filter(r => String(r.created || '').startsWith(targetMonth));
  if (!targetRecords.length) { alert("该月无记录"); return; }
  const grouped = {};
  targetRecords.forEach(r => {
    const cat = r.category || '未分类';
    if (!grouped[cat]) grouped[cat] = [];
    grouped[cat].push({ 内容: r.title, 进度: r.progress, 备注: r.remark, 子任务: (r.subtasks || []).map(s => (s.done ? '已' : '未') + s.text).join('；') });
  });

  // 月份标题由代码直接拼，别再靠替换，避免少一个「月」字
  const [yy, mm] = targetMonth.split('-');
  const monthLabel = `${yy}年${Number(mm)}月`;
  let promptPrefix = getPrompt('summary').replace(/X月/g, monthLabel);
  // 她改过的提示词里可能没有「X月」这个占位，补一行月份，免得汇报里没有月份
  if (promptPrefix.indexOf(monthLabel) < 0) promptPrefix = `本次汇报月份：${monthLabel}\n\n${promptPrefix}`;

  let corpus = getPrompt('corpus');
  if (corpus) promptPrefix += `\n\n【重要要求：请严格模仿以下我的历史汇报风格】：\n${corpus}\n\n`;

  promptPrefix += `\n\n【硬性要求】\n1. 「工作分类汇报」只写数据里进度为「已完成」或「进行中」的事项：进度「已完成」的按成果写，进度「进行中」的按“正在推进”写，不要写成已完成。\n2. 「下一步计划」只能来自数据里进度为「未开始」或「进行中」的事项，不得编造数据里没有的内容；一条都没有就写「无」。\n3. 数据里的 [[N1]]、[[P1]] 这类代号原样保留，不要改写、不要翻译。\n\n`;

  const r = redactText(JSON.stringify(grouped));
  const prompt = `${promptPrefix}数据：\n${r.text}`;

  const btn = document.getElementById('btnGenerateSummary');
  btn.textContent = "生成中..."; btn.disabled = true;
  document.getElementById('summaryResultArea').style.display = 'block';
  try {
    const raw = await callDeepSeek(prompt, 4000);
    const rr = restoreText(raw, r.map);
    document.getElementById('summaryResult').value = rr.text;
    if (rr.missing) showToast(`有 ${rr.missing} 个代号没能换回真值，请自己核对一下。`, 'error', 8000);
    let savedName = null;
    try { savedName = await writeSummaryFile(targetMonth, rr.text); } catch (e) { console.log('写入月度总结失败', e); }
    if (savedName) showToast(`已保存到「${reportDirHandle.name}」：${savedName}`, 'info', 6000);
    else if (!reportDirHandle) showToast('还没设置保存目录，结果只在窗口里；请先「一键复制」，或到【管理 → 数据与备份】设置月度总结保存目录。', 'error', 8000);
    else showToast('写入保存目录失败（可能没给授权），请先「一键复制」或重新设置目录。', 'error', 8000);
  } catch (e) {
    document.getElementById('summaryResult').value = e.message;
  }
  btn.textContent = "开始生成"; btn.disabled = false;
});
document.getElementById('btnCopySummary').addEventListener('click', () => {
  navigator.clipboard.writeText(document.getElementById('summaryResult').value).then(() => showToast('已复制到剪贴板', 'info', 2500));
});

/* ================= 日历与年份解耦 ================= */
const calMonthsEl = document.getElementById('calMonths');
const MONTH_NAMES = ['1月', '2月', '3月', '4月', '5月', '6月', '7月', '8月', '9月', '10月', '11月', '12月'];

function renderCalendar() {
  const today = new Date();
  const currentRealYear = today.getFullYear();
  document.getElementById('calYearText').textContent = `${calYear}年`;

  // 「📅 回到本月」常显；当前已经在本月时灰掉不可点
  const backBtn = document.getElementById('btnBackToCurrent');
  if (backBtn) {
    backBtn.disabled = (calYear === currentRealYear && selMonth === today.getMonth());
    backBtn.title = backBtn.disabled ? '当前已经是本月' : '回到本月，只看本月录入的事项';
  }

  calMonthsEl.innerHTML = '';
  MONTH_NAMES.forEach((name, idx) => {
    const btn = document.createElement('button');
    btn.className = 'cal-btn';
    btn.textContent = name;
    if (calYear === currentRealYear && idx === today.getMonth()) btn.classList.add('today');
    if (selMonth === idx) btn.classList.add('active');
    btn.onclick = () => {
      selMonth = (selMonth === idx) ? null : idx;
      editingId = null;
      persistFilters(); renderCalendar(); render();
    };
    calMonthsEl.appendChild(btn);
  });

  document.getElementById('calTip').textContent = selMonth === null
    ? (calYear === currentRealYear ? '当前显示：全部工作事项' : `当前显示：全部工作事项 (日历选中${calYear}年)`)
    : `当前显示：${calYear}年${selMonth + 1}月录入的工作`;
}

document.getElementById('btnYearPrev').onclick = () => { calYear--; selMonth = null; editingId = null; renderCalendar(); render(); };
document.getElementById('btnYearNext').onclick = () => { calYear++; selMonth = null; editingId = null; renderCalendar(); render(); };
document.getElementById('btnBackToCurrent').onclick = () => {
  calYear = new Date().getFullYear();
  selMonth = new Date().getMonth();
  editingId = null;
  renderCalendar(); render();
};

/* ================= 每日提醒 ================= */
function checkDailyReminder() {
  const today = todayStr();
  if (localStorage.getItem(LAST_LOGIN_KEY) === today) return;
  const dueTasks = records.filter(r => {
    if (r.progress === STATUS_DONE || !r.due) return false;
    return String(r.due).slice(0, 10) <= today;
  });

  if (dueTasks.length > 0) {
    const list = document.getElementById('dailyReminderList');
    list.innerHTML = `
      <table class="reminder-table">
        <thead><tr><th>类型</th><th>工作内容</th><th>时限</th><th>操作</th></tr></thead>
        <tbody>
          ${dueTasks.map(r => `
            <tr>
              <td>${escapeHtml(r.category)}</td>
              <td>${escapeHtml(r.title)}</td>
              <td><span style="color:${String(r.due).slice(0, 10) < today ? '#d92d20' : '#b54708'}">${fmt(r.due)}</span></td>
              <td class="reminder-actions">
                <button class="btn" style="padding:2px 6px;font-size:12px;" onclick="window.reminderDone('${r.id}')">完成</button>
                <button class="btn" style="padding:2px 6px;font-size:12px;" onclick="window.reminderEdit('${r.id}')">编辑</button>
              </td>
            </tr>
          `).join('')}
        </tbody>
      </table>
    `;
    document.getElementById('dailyReminderMask').style.display = 'flex';
  }
  localStorage.setItem(LAST_LOGIN_KEY, today);
}
document.getElementById('btnCloseReminder').onclick = () => document.getElementById('dailyReminderMask').style.display = 'none';
window.reminderDone = function(id) {
  const rec = records.find(r => r.id === id);
  if (rec) { rec.progress = STATUS_DONE; rec.timestamp = Date.now(); saveData(); render(); document.getElementById('dailyReminderMask').style.display = 'none'; }
};
window.reminderEdit = function(id) {
  editingId = id;
  document.getElementById('dailyReminderMask').style.display = 'none';
  render();
};

/* ================= 数据过滤与渲染 ================= */
function renderStats() {
  const ym = todayStr().slice(0, 7);
  const monthRecords = records.filter(r => String(r.created || '').startsWith(ym));
  document.getElementById('statsBar').innerHTML =
    `<span>本月新增 <b>${monthRecords.length}</b></span><span>本月完成 <b>${monthRecords.filter(r => r.progress === STATUS_DONE).length}</b></span>` +
    `<span>当前逾期 <b>${records.filter(r => dueState(r) === 'overdue').length}</b></span><span>全部记录 <b>${records.length}</b></span>`;
}
function persistFilters() {
  saveFilters({
    search: document.getElementById('searchInput').value,
    alert: document.getElementById('filterAlert').value,
    progress: document.getElementById('filterProgress').value,
    priority: document.getElementById('filterPriority').value,
    category: document.getElementById('filterCategory').value,
    sortBy: document.getElementById('sortBy').value,
    selMonth: selMonth
  });
}
function restoreFilters() {
  if (savedFilters.search) document.getElementById('searchInput').value = savedFilters.search;
  if (savedFilters.alert) document.getElementById('filterAlert').value = savedFilters.alert;
  if (savedFilters.progress) document.getElementById('filterProgress').value = savedFilters.progress;
  if (savedFilters.priority) document.getElementById('filterPriority').value = savedFilters.priority;
  if (savedFilters.category) document.getElementById('filterCategory').value = savedFilters.category;
  if (savedFilters.sortBy) document.getElementById('sortBy').value = savedFilters.sortBy;
}
// 只在选项本身变化时重建下拉，避免每次搜索重建导致焦点丢失
function refreshOptionSelects() {
  fillFilterSelect('filterProgress', options.progress, '全部进度');
  fillFilterSelect('filterPriority', options.priority, '全部紧急程度');
  fillFilterSelect('filterCategory', options.category, '全部工作类型');
}
function fillFilterSelect(id, list, placeholder) {
  const el = document.getElementById(id);
  if (!el) return;
  const cur = el.value;
  el.innerHTML = `<option value="">${placeholder}</option>` + list.map(o => `<option value="${escapeHtml(o)}">${escapeHtml(o)}</option>`).join('');
  if (list.includes(cur)) el.value = cur;
}

const tbody = document.getElementById('tableBody');
function priorityClass(p) {
  if (PRIORITY_CLASS[p]) return PRIORITY_CLASS[p];
  const idx = options.priority.indexOf(p);
  return ['urgent', 'normal', 'longterm'][idx] || 'normal';
}
function buildSelect(list, selected) { return `<select class="inline-input">${list.map(o => `<option value="${escapeHtml(o)}"${o === selected ? ' selected' : ''}>${escapeHtml(o)}</option>`).join('')}</select>`; }
// 一行操作按钮（查看态）：编辑 / 复制 / 完成 / 删除 —— 宽屏表格与手机展开区共用
function rowActionButtons(r) {
  return `<button data-act="edit" data-id="${r.id}">编辑</button><button data-act="copy" data-id="${r.id}">复制</button>${r.progress !== STATUS_DONE ? `<button data-act="done" data-id="${r.id}">完成</button>` : ''}<button data-act="del" data-id="${r.id}" class="btn danger" style="border:none;">删除</button>`;
}

function renderSubtasksView(r) {
  const st = r.subtasks || []; if (!st.length) return '';
  const done = st.filter(s => s.done).length;
  const id = 'st_' + r.id;
  return `<div class="subtask-box"><span class="subtask-toggle" data-toggle="${id}">子任务 ${done}/${st.length} ▾</span><div class="subtask-list" id="${id}">${st.map((s, i) => `<div class="subtask-item ${s.done ? 'done' : ''}"><input type="checkbox" data-stid="${s.id}" data-rid="${r.id}" ${s.done ? 'checked' : ''} /><span class="st-no">${i + 1}.</span><span>${escapeHtml(s.text)}</span></div>`).join('')}</div></div>`;
}
function renderSubtasksEdit(r) {
  const st = r.subtasks || [];
  const rows = st.map((s, i) => `<div class="subtask-item" data-strow="${s.id}"><input type="checkbox" class="st-done" ${s.done ? 'checked' : ''} /><span class="st-no">${i + 1}.</span><input class="inline-input st-text" value="${escapeHtml(s.text)}" /><button class="btn danger" data-stdel="${s.id}" style="border:none;padding:2px 6px;">×</button></div>`).join('');
  return `<div class="subtask-box"><div class="subtask-list open" id="edit_st_${r.id}">${rows}</div><button class="btn" data-stadd="${r.id}" style="margin-top:6px;padding:3px 10px;font-size:12px;">+ 添加子任务</button></div>`;
}
function renderAttachmentsView(r) {
  const atts = r.attachments || [];
  if (!atts.length) return '';
  const tipOf = a => (a.stored ? (a.isImage ? '点击预览这张图片' : '点击打开（图片/PDF 直接预览，其他类型打开附件库文件夹）') : '点击复制文件名到剪贴板');
  const imgs = atts.filter(a => a.isImage && a.base64)
    .map(a => `<img src="${a.base64}" class="table-thumb" title="${tipOf(a)}" data-att="${escapeHtml(a.name || a.originalName || '')}" data-att-store="${a.stored ? '1' : '0'}" data-att-img="1">`).join('');
  const files = atts.filter(a => !a.isImage || !a.base64)
    .map(a => `<span class="table-file-tag" style="cursor:pointer;" title="${tipOf(a)}" data-att="${escapeHtml(a.name || a.originalName || '')}" data-att-store="${a.stored ? '1' : '0'}" data-att-img="${a.isImage ? '1' : '0'}">📎 ${escapeHtml(a.originalName || a.name || '')}</span>`).join('');
  return `<div class="table-attachments">${imgs}${files}</div>`;
}

// 手机窄屏：录入时间与工作类型合并成一格、上下两行，省一列宽度
function isNarrow() {
  try { return !!(typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(max-width: 640px)').matches); }
  catch (e) { return false; }
}
let lastNarrow = null;

function render() {
  const kw = document.getElementById('searchInput').value.trim().toLowerCase();
  const fAlert = document.getElementById('filterAlert').value;
  const fProgress = document.getElementById('filterProgress').value;
  const fPriority = document.getElementById('filterPriority').value;
  const fCategory = document.getElementById('filterCategory').value;
  const sortBy = document.getElementById('sortBy').value;
  const today = todayStr();

  let list = records.filter(r => {
    // 选了月份就按年+月过滤；没选月份则不分年份，全部显示
    if (selMonth !== null) {
      if (!String(r.created || '').startsWith(`${calYear}-${pad(selMonth + 1)}`)) return false;
    }

    if (fAlert === 'overdue' && dueState(r) !== 'overdue') return false;
    if (fAlert === 'today' && String(r.due || '').slice(0, 10) !== today) return false;
    if (summaryFilterActive && (dueState(r) !== 'overdue' && dueState(r) !== 'soon')) return false;
    if (fProgress && r.progress !== fProgress) return false;
    if (fPriority && r.priority !== fPriority) return false;
    if (fCategory && r.category !== fCategory) return false;
    if (kw && !(String(r.title || '') + ' ' + String(r.remark || '')).toLowerCase().includes(kw)) return false;
    return true;
  });

  const priOrder = {}; options.priority.forEach((p, i) => priOrder[p] = i);
  list.sort((a, b) => {
    if (sortBy === 'created_asc') return String(a.created || '').localeCompare(String(b.created || '')) || (a.timestamp || 0) - (b.timestamp || 0);
    if (sortBy === 'due_asc') return a.due ? (b.due ? a.due.localeCompare(b.due) : -1) : 1;
    if (sortBy === 'priority') return (priOrder[a.priority] ?? 99) - (priOrder[b.priority] ?? 99);
    return String(b.created || '').localeCompare(String(a.created || '')) || (b.timestamp || 0) - (a.timestamp || 0);
  });

  visibleIds = new Set(list.map(r => r.id));
  const narrow = isNarrow();
  lastNarrow = narrow;

  tbody.innerHTML = '';
  document.getElementById('emptyTip').style.display = list.length ? 'none' : 'block';

  list.forEach(r => {
    const tr = document.createElement('tr');
    const ds = dueState(r);
    if (ds === 'overdue') tr.classList.add('overdue');
    if (ds === 'soon') tr.classList.add('soon');
    if (r.id === editingId) tr.classList.add('editing');

    if (r.id === editingId) {
      if (narrow) {
        // 手机：编辑态整行仍是两列，可改的字段竖排在「工作内容」格里，避免横向滑动
        tr.classList.add('m-edit');
        tr.innerHTML = `
          <td class="date-cell">${fmt(r.created)}<div class="cat-in-date-edit">${buildSelect(options.category, r.category)}</div></td>
          <td class="title-cell editing-title" colspan="8">
            <textarea class="inline-input inline-textarea" data-field="title" rows="3">${escapeHtml(r.title)}</textarea>
            ${renderSubtasksEdit(r)}
            <div class="m-edit-fields">
              <label>紧急程度${buildSelect(options.priority, r.priority)}</label>
              <label>进度${buildSelect(options.progress, r.progress)}</label>
              <label>完成时限<input class="inline-input" type="date" data-field="due" value="${r.due ? String(r.due).slice(0, 10) : ''}" /></label>
              <label>备注<textarea class="inline-input inline-textarea" data-field="remark" rows="2">${escapeHtml(r.remark || '')}</textarea></label>
            </div>
            <div class="row-actions" style="margin-top:10px;"><button class="btn primary" data-act="save" data-id="${r.id}">保存</button><button class="btn" data-act="cancel" data-id="${r.id}">取消</button></div>
          </td>
        `;
        tr.querySelectorAll('textarea.inline-textarea').forEach(autoGrow);
      } else {
        tr.innerHTML = `
          <td><input type="checkbox" class="row-check" data-id="${r.id}" ${selectedIds.has(r.id) ? 'checked' : ''} /></td>
          <td>${fmt(r.created)}</td><td>${buildSelect(options.category, r.category)}</td>
          <td class="title-cell editing-title"><textarea class="inline-input inline-textarea" data-field="title" rows="3">${escapeHtml(r.title)}</textarea>${renderSubtasksEdit(r)}</td>
          <td>${buildSelect(options.priority, r.priority)}</td>
          <td>${buildSelect(options.progress, r.progress)}</td>
          <td><input class="inline-input" type="date" data-field="due" value="${r.due ? String(r.due).slice(0, 10) : ''}" /></td>
          <td class="title-cell editing-remark"><textarea class="inline-input inline-textarea" data-field="remark" rows="2">${escapeHtml(r.remark || '')}</textarea></td>
          <td><div class="row-actions"><button class="btn primary" data-act="save" data-id="${r.id}">保存</button><button class="btn" data-act="cancel" data-id="${r.id}">取消</button></div></td>
        `;
        tr.querySelectorAll('textarea.inline-textarea').forEach(autoGrow);
      }
    } else if (narrow) {
      // 手机折叠态：整行只留「时间/类型 + 工作内容」两列铺满屏幕，其余列收进展开详情。
      // 展开内容直接嵌进「工作内容」列里（不另起整行），左列随整行高度自然延下来。
      const expanded = expandedIds.has(r.id);
      tr.classList.add('m-row');
      tr.innerHTML = `
        <td class="m-hide"><input type="checkbox" class="row-check" data-id="${r.id}" ${selectedIds.has(r.id) ? 'checked' : ''} /></td>
        <td class="date-cell">${fmt(r.created)}<div class="cat-in-date">${escapeHtml(r.category || '')}</div></td>
        <td class="title-cell">
          <div class="title-text">${r.src === 'mobile' ? '<span class="src-mobile" title="来自手机录入">📱</span>' : ''}${escapeHtml(r.title)}</div>
          ${renderSubtasksView(r)}
          <div class="m-titlebar"><button class="m-toggle" data-mtoggle="${r.id}">${expanded ? '▾ 收起' : '▸ 详情'}</button></div>
          ${expanded ? `<div class="m-detail-grid">
            <div class="m-detail-row"><span class="m-detail-k">紧急程度</span><span class="tag ${priorityClass(r.priority)}">${escapeHtml(r.priority)}</span></div>
            <div class="m-detail-row"><span class="m-detail-k">进度</span><span class="m-detail-v">${escapeHtml(r.progress)}</span></div>
            <div class="m-detail-row"><span class="m-detail-k">完成时限</span><span class="m-detail-v">${fmt(r.due) || '—'}</span></div>
            <div class="m-detail-row"><span class="m-detail-k">备注</span><span class="m-detail-v">${escapeHtml(r.remark || '') || '—'}</span></div>
            ${(r.attachments && r.attachments.length) ? `<div class="m-detail-row"><span class="m-detail-k">附件</span><span class="m-detail-v">${renderAttachmentsView(r)}</span></div>` : ''}
            <div class="m-detail-actions row-actions">${rowActionButtons(r)}</div>
          </div>` : ''}
        </td>
        <td class="m-hide"><span class="tag ${priorityClass(r.priority)}">${escapeHtml(r.priority)}</span></td>
        <td class="m-hide">${escapeHtml(r.progress)}</td>
        <td class="m-hide">${fmt(r.due)}</td>
        <td class="m-hide remark-cell">${escapeHtml(r.remark || '')}</td>
        <td class="m-hide"><div class="row-actions">${rowActionButtons(r)}</div></td>
      `;
    } else {
      tr.innerHTML = `
        <td><input type="checkbox" class="row-check" data-id="${r.id}" ${selectedIds.has(r.id) ? 'checked' : ''} /></td>
        <td>${fmt(r.created)}</td><td>${escapeHtml(r.category || '')}</td>
        <td class="title-cell">
          <div class="title-text">${r.src === 'mobile' ? '<span class="src-mobile" title="来自手机录入">📱</span>' : ''}${escapeHtml(r.title)}</div>
          ${renderSubtasksView(r)}
          ${renderAttachmentsView(r)}
        </td>
        <td><span class="tag ${priorityClass(r.priority)}">${escapeHtml(r.priority)}</span></td>
        <td>${escapeHtml(r.progress)}</td>
        <td>${fmt(r.due)}</td>
        <td class="remark-cell">${escapeHtml(r.remark || '')}</td>
        <td><div class="row-actions">${rowActionButtons(r)}</div></td>
      `;
    }
    tbody.appendChild(tr);
  });

  updateBatchBar();
  renderStats();

  const overdue = records.filter(r => dueState(r) === 'overdue').length;
  const soon = records.filter(r => dueState(r) === 'soon').length;
  const bar = document.getElementById('summaryBar');
  if (overdue === 0 && soon === 0) { bar.style.display = 'none'; bar.onclick = null; }
  else {
    bar.style.display = 'block';
    bar.innerHTML = `⚠️ 当前有 <b>${overdue}</b> 条已逾期，<b>${soon}</b> 条 24 小时内到期。点击此处快速筛选。`;
    bar.onclick = () => { summaryFilterActive = !summaryFilterActive; render(); };
  }
  // 行内编辑结束后（editingId 已清空）把之前延后的云端拉取补上
  if (pendingCloudPull && editingId === null) flushPendingCloudPull();
}

function clearSelection() {
  selectedIds.clear();
  updateBatchBar();
}
function updateBatchBar() {
  const bar = document.getElementById('batchBar');
  const count = selectedIds.size;
  bar.style.display = count > 0 ? 'flex' : 'none';
  document.getElementById('batchCount').textContent = `已选 ${count} 条`;

  const all = document.getElementById('checkAll');
  const vis = Array.from(visibleIds);
  const selInView = vis.filter(id => selectedIds.has(id)).length;
  all.checked = vis.length > 0 && selInView === vis.length;
  all.indeterminate = selInView > 0 && selInView < vis.length;
}
function idsInView() { return Array.from(selectedIds).filter(id => visibleIds.has(id)); }

document.getElementById('checkAll').onchange = (e) => {
  if (e.target.checked) {
    visibleIds.forEach(id => selectedIds.add(id));
    tbody.querySelectorAll('input.row-check').forEach(cb => { cb.checked = true; });
  } else {
    selectedIds.clear();
    tbody.querySelectorAll('input.row-check').forEach(cb => { cb.checked = false; });
  }
  updateBatchBar();
};
tbody.addEventListener('change', e => {
  const cb = e.target.closest('input.row-check');
  if (cb) { if (cb.checked) selectedIds.add(cb.dataset.id); else selectedIds.delete(cb.dataset.id); updateBatchBar(); }
});
document.getElementById('btnBatchDone').onclick = () => {
  const ids = idsInView();
  if (!ids.length) { showToast('没有选中的可见记录', 'info', 2500); return; }
  if (confirm(`将选中的 ${ids.length} 条标记为已完成？`)) {
    records.forEach(r => { if (ids.includes(r.id)) r.progress = STATUS_DONE; });
    saveData(); selectedIds.clear(); render();
  }
};
document.getElementById('btnBatchDel').onclick = () => {
  const ids = idsInView();
  if (!ids.length) { showToast('没有选中的可见记录', 'info', 2500); return; }
  if (confirm(`确定删除选中的 ${ids.length} 条？`)) {
    addTombstones(ids);
    records = records.filter(r => !ids.includes(r.id));
    saveData(); selectedIds.clear(); render();
  }
};
document.getElementById('btnBatchClear').onclick = () => { clearSelection(); tbody.querySelectorAll('input.row-check').forEach(cb => { cb.checked = false; }); };

document.getElementById('btnAdd').onclick = () => openModal();
document.getElementById('btnManage').onclick = openManage;
document.getElementById('btnQuickSave').onclick = quickSave;
document.getElementById('quickInput').onkeydown = e => {
  // 中文输入法回车选词时不要触发保存
  if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) quickSave();
};

function quickSave() {
  const input = document.getElementById('quickInput'); const text = input.value.trim(); if (!text) return;
  records.push(normalizeRecord({ id: uid(), title: text, category: firstOf(options.category), priority: options.priority.includes('一般') ? '一般' : firstOf(options.priority), progress: firstOf(options.progress) || '未开始', due: getDefaultDueDate(), remark: '', subtasks: [], attachments: [], created: todayStr(), timestamp: Date.now(), src: isMobileDevice() ? 'mobile' : '' }));
  saveData(); input.value = ''; renderCalendar(); render();
}

tbody.addEventListener('click', e => {
  const attEl = e.target.closest('[data-att]');
  if (attEl) {
    const rowEl = attEl.closest('tr');
    const idEl = rowEl ? rowEl.querySelector('[data-id]') : null;
    openAttachment(attEl.dataset.att, attEl.dataset.attStore === '1', attEl.dataset.attImg === '1', idEl ? idEl.dataset.id : null);
    return;
  }

  const toggle = e.target.closest('[data-toggle]');
  if (toggle) { document.getElementById(toggle.dataset.toggle).classList.toggle('open'); return; }
  const mt = e.target.closest('[data-mtoggle]');
  if (mt) { const id = mt.dataset.mtoggle; if (expandedIds.has(id)) expandedIds.delete(id); else expandedIds.add(id); render(); return; }
  const cb = e.target.closest('input[type="checkbox"][data-stid]');
  if (cb) {
    const rec = records.find(r => r.id === cb.dataset.rid);
    if (rec) {
      const st = (rec.subtasks || []).find(s => s.id === cb.dataset.stid);
      if (st) {
        st.done = cb.checked; rec.timestamp = Date.now(); saveData();
        // 局部更新计数与删除线，避免整表重绘导致展开状态丢失
        const item = cb.closest('.subtask-item');
        if (item) item.classList.toggle('done', cb.checked);
        const box = cb.closest('.subtask-box');
        const toggleEl = box && box.querySelector('.subtask-toggle');
        if (toggleEl) { const sts = rec.subtasks || []; toggleEl.textContent = `子任务 ${sts.filter(s => s.done).length}/${sts.length} ▾`; }
      }
    }
    return;
  }

  const addBtn = e.target.closest('[data-stadd]');
  if (addBtn) { const rec = records.find(r => r.id === addBtn.dataset.stadd); if (rec) { collectSubtasksFromEditingRow(rec); rec.subtasks.push({ id: uid(), text: '', done: false }); rec.timestamp = Date.now(); saveData(); render(); } return; }
  const delBtn = e.target.closest('[data-stdel]');
  if (delBtn) { const rec = records.find(r => r.id === editingId); if (rec) { collectSubtasksFromEditingRow(rec); rec.subtasks = rec.subtasks.filter(s => s.id !== delBtn.dataset.stdel); rec.timestamp = Date.now(); saveData(); render(); } return; }

  const btn = e.target.closest('button[data-act]');
  if (!btn) return;
  const id = btn.dataset.id; const act = btn.dataset.act; const rec = records.find(r => r.id === id); if (!rec) return;

  if (act === 'edit') { editingId = id; render(); }
  else if (act === 'cancel') { editingId = null; render(); }
  else if (act === 'save') saveInline(id);
  else if (act === 'done') { rec.progress = STATUS_DONE; rec.timestamp = Date.now(); saveData(); render(); }
  else if (act === 'copy') { const newRec = { ...rec, id: uid(), progress: firstOf(options.progress), due: '', subtasks: (rec.subtasks || []).map(s => ({ id: uid(), text: s.text, done: false })), created: todayStr(), timestamp: Date.now(), src: isMobileDevice() ? 'mobile' : '' }; records.push(newRec); saveData(); render(); }
  else if (act === 'del') { if (confirm('确定删除？')) { addTombstones([id]); records = records.filter(r => r.id !== id); selectedIds.delete(id); saveData(); render(); } }
});

function saveInline(id) {
  const tr = tbody.querySelector('tr.editing');
  if (!tr) {
    editingId = null;
    showToast('这条记录已不在当前视图（可能被筛选或月份切换），修改未保存。', 'error', 5000);
    render();
    return;
  }
  const rec = records.find(r => r.id === id); if (!rec) return;
  const selects = tr.querySelectorAll('select.inline-input');
  const titleEl = tr.querySelector('[data-field="title"]');
  if (!titleEl.value.trim()) { alert('内容不能为空'); titleEl.focus(); return; }

  rec.title = titleEl.value.trim(); rec.category = selects[0]?.value; rec.priority = selects[1]?.value; rec.progress = selects[2]?.value;
  rec.due = tr.querySelector('[data-field="due"]').value; rec.remark = tr.querySelector('[data-field="remark"]').value.trim();

  const newSubs = [];
  tr.querySelectorAll('[data-strow]').forEach(row => { const text = row.querySelector('.st-text').value.trim(); if (text) newSubs.push({ id: row.dataset.strow, text, done: row.querySelector('.st-done').checked }); });
  rec.subtasks = newSubs;
  rec.timestamp = Date.now();
  saveData(); editingId = null; render();
}
function collectSubtasksFromEditingRow(rec) {
  const tr = tbody.querySelector('tr.editing'); if (!tr) return;
  const newSubs = [];
  tr.querySelectorAll('[data-strow]').forEach(row => { const text = row.querySelector('.st-text').value.trim(); newSubs.push({ id: row.dataset.strow, text, done: row.querySelector('.st-done').checked }); });
  rec.subtasks = newSubs;
}

let searchTimer = null;
document.getElementById('searchInput').addEventListener('input', () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => { persistFilters(); render(); }, 150);
});
['filterAlert', 'filterProgress', 'filterPriority', 'filterCategory', 'sortBy'].forEach(id => {
  document.getElementById(id).addEventListener('input', () => {
    editingId = null;
    clearSelection();
    persistFilters(); render();
  });
});

/* ================= 草稿防丢（弹窗误关也不丢内容） ================= */
let draftTimer = null;

function readDraft() {
  try { return JSON.parse(localStorage.getItem(DRAFT_KEY)); } catch (e) { return null; }
}
function collectFormDraft() {
  const v = id => { const el = document.getElementById(id); return el ? el.value : ''; };
  // 只记已存进附件库的附件（靠文件名引用，恢复后仍能打开）；没入库的图片带 base64 太大，不入草稿
  const keptAtt = currentAttachments.filter(a => a.stored);
  return {
    title: v('fTitle'), category: v('fCategory'), priority: v('fPriority'),
    progress: v('fProgress'), due: v('fDue'), remark: v('fRemark'),
    subtasks: Array.from(document.querySelectorAll('#aiSubtaskList input')).map(el => String(el.value || '').trim()).filter(Boolean),
    attachments: keptAtt.map(a => ({ name: a.name, originalName: a.originalName, isImage: !!a.isImage, stored: true, size: a.size })),
    droppedAttachments: currentAttachments.length - keptAtt.length,
    savedAt: Date.now()
  };
}
function isDraftEmpty(d) {
  if (!d) return true;
  return !String(d.title || '').trim() && !String(d.remark || '').trim()
    && !(Array.isArray(d.subtasks) && d.subtasks.length)
    && !(Array.isArray(d.attachments) && d.attachments.length);
}
function saveDraftNow() {
  if (modalMask.style.display === 'none') return;
  const d = collectFormDraft();
  if (isDraftEmpty(d)) { localStorage.removeItem(DRAFT_KEY); return; }
  localStorage.setItem(DRAFT_KEY, JSON.stringify(d));
}
function scheduleDraftSave() {
  clearTimeout(draftTimer);
  draftTimer = setTimeout(saveDraftNow, 400);
}
function clearDraft() { clearTimeout(draftTimer); localStorage.removeItem(DRAFT_KEY); }

function hideDraftBar() { const el = document.getElementById('draftBar'); if (el) el.style.display = 'none'; }
function showDraftBar(d) {
  const el = document.getElementById('draftBar');
  if (!el) return;
  let msg = d && d.savedAt
    ? `已填回上次没保存的内容（保存于 ${new Date(d.savedAt).toLocaleString('zh-CN', { hour12: false })}）`
    : '已填回上次没保存的内容';
  const dropped = d && d.droppedAttachments ? Number(d.droppedAttachments) : 0;
  if (dropped > 0) msg += `；有 ${dropped} 个没进附件库的文件没能恢复，请重新插入`;
  document.getElementById('draftBarText').textContent = msg;
  el.style.display = 'flex';
}
function setSelectIfExists(id, val) {
  const el = document.getElementById(id);
  if (!el || val == null || val === '') return;
  if (Array.from(el.options).some(o => o.value === String(val))) el.value = String(val);
}
function applyDraftToForm(d) {
  document.getElementById('fTitle').value = d.title || '';
  setSelectIfExists('fCategory', d.category);
  setSelectIfExists('fPriority', d.priority);
  setSelectIfExists('fProgress', d.progress);
  if (d.due) document.getElementById('fDue').value = d.due;
  document.getElementById('fRemark').value = d.remark || '';
  currentAttachments = (Array.isArray(d.attachments) ? d.attachments : []).map(a => Object.assign({}, a, { base64: '' }));
  renderAttachmentList();
  renderAiSubtaskDrafts(Array.isArray(d.subtasks) ? d.subtasks : []);
}

/* ================= 弹窗与新增 ================= */
const modalMask = document.getElementById('modalMask');
const workForm = document.getElementById('workForm');

function resetFormFields() {
  document.getElementById('fTitle').value = '';
  document.getElementById('fRemark').value = '';
  fillSelect(document.getElementById('fCategory'), options.category, firstOf(options.category));
  fillSelect(document.getElementById('fPriority'), options.priority, options.priority.includes('一般') ? '一般' : firstOf(options.priority));
  fillSelect(document.getElementById('fProgress'), options.progress, firstOf(options.progress) || '未开始');
  document.getElementById('fDue').value = getDefaultDueDate();
  currentAttachments = []; renderAttachmentList();
  polishOriginalText = null;
  document.getElementById('btnPolishUndo').style.display = 'none';
  renderAiSubtaskDrafts([]);
}

function openModal() {
  workForm.reset(); document.getElementById('fId').value = ''; document.getElementById('modalTitle').textContent = '新增工作';
  resetFormFields();
  const d = readDraft();
  if (d && !isDraftEmpty(d)) { applyDraftToForm(d); showDraftBar(d); }
  else { hideDraftBar(); }
  modalMask.style.display = 'flex'; document.getElementById('fTitle').focus();
}

// 关弹窗前先确认：有内容就不许悄悄关掉
function requestCloseModal() {
  if (isDraftEmpty(collectFormDraft())) { clearDraft(); modalMask.style.display = 'none'; return; }
  if (!confirm('这条还没保存，确定放弃吗？\n\n点「确定」会关掉弹窗并清掉草稿。')) return;
  clearDraft(); hideDraftBar();
  modalMask.style.display = 'none';
}

document.getElementById('btnCancel').onclick = requestCloseModal;
document.getElementById('btnDraftDiscard').onclick = () => {
  clearDraft(); hideDraftBar(); resetFormFields();
  showToast('已清空草稿，可以重新填。', 'info', 3000);
};
// 点弹窗外不再关闭（误点不再丢内容）
document.addEventListener('keydown', e => {
  if (e.key !== 'Escape') return;
  const polish = document.getElementById('polishMask');
  if (polish && polish.style.display !== 'none') {
    polish.style.display = 'none';
    showToast('已保留你原来的文字，分类等信息不变。', 'info', 3000);
    return;
  }
  if (modalMask.style.display !== 'none') { requestCloseModal(); return; }
  const perf = document.getElementById('perfMask');
  if (perf && perf.style.display !== 'none') { perf.style.display = 'none'; return; }
  if (manageModalMask.style.display !== 'none') manageModalMask.style.display = 'none';
});
['fTitle', 'fCategory', 'fPriority', 'fProgress', 'fDue', 'fRemark'].forEach(id => {
  const el = document.getElementById(id);
  if (!el) return;
  el.addEventListener('input', scheduleDraftSave);
  el.addEventListener('change', scheduleDraftSave);
});
document.getElementById('aiSubtaskList').addEventListener('input', scheduleDraftSave);

// 本地字面相似度（二元组 Dice 系数），用来先免费筛一遍，AI 只处理中间的模糊区间
function titleBigrams(text) {
  const t = String(text || '').replace(/[\s，,。.、；;：:！!？?（）()【】\[\]“”"'’_-]+/g, '').toLowerCase();
  const out = [];
  for (let i = 0; i < t.length - 1; i++) out.push(t.slice(i, i + 2));
  if (!out.length && t) out.push(t);
  return out;
}
function titleSimilarity(a, b) {
  const A = titleBigrams(a), B = titleBigrams(b);
  if (!A.length || !B.length) return 0;
  const map = new Map();
  A.forEach(g => map.set(g, (map.get(g) || 0) + 1));
  let hit = 0;
  B.forEach(g => {
    const c = map.get(g);
    if (c) { hit++; map.set(g, c - 1); }
  });
  return (2 * hit) / (A.length + B.length);
}

const DUP_HIT = 0.6;   // 只在这个相似度以上提示，纯本地判断，不发请求
const DUP_ASK = 0.35;  // 低于这个相似度就不必算
function checkDuplicateOnSave(title) {
  const scored = records
    .map(r => ({ title: String(r.title || ''), sim: titleSimilarity(title, r.title) }))
    .filter(x => x.sim >= DUP_ASK)
    .sort((a, b) => b.sim - a.sim)
    .slice(0, 5);
  if (!scored.length) return;

  if (scored[0].sim >= DUP_HIT) {
    showToast(`提示：与已有记录「${scored[0].title.slice(0, 16)}」很像（相似度 ${Math.round(scored[0].sim * 100)}%），请确认是不是同一件事。`, 'info', 6000);
  }
}

workForm.onsubmit = e => {
  e.preventDefault();
  const subtasks = Array.from(document.querySelectorAll('#aiSubtaskList input'))
    .map(el => String(el.value || '').trim())
    .filter(Boolean)
    .map(text => ({ id: uid(), text, done: false }));
  const data = {
    title: document.getElementById('fTitle').value.trim(), category: document.getElementById('fCategory').value,
    priority: document.getElementById('fPriority').value, progress: document.getElementById('fProgress').value,
    due: document.getElementById('fDue').value, remark: document.getElementById('fRemark').value.trim(),
    subtasks, attachments: currentAttachments, created: todayStr(), timestamp: Date.now(),
    src: isMobileDevice() ? 'mobile' : ''
  };
  if (!data.title) return;

  checkDuplicateOnSave(data.title);

  records.push(normalizeRecord({ id: uid(), ...data }));
  saveData(); clearDraft(); hideDraftBar();
  modalMask.style.display = 'none'; renderCalendar(); render();
};

/* ================= 管理面板 ================= */
const manageModalMask = document.getElementById('manageModalMask');
const manageListEl = document.getElementById('manageList');

function openManage() {
  manageTab = 'category';
  renderManageTabs();
  renderManageList();
  manageModalMask.style.display = 'flex';
}
function renderManageTabs() {
  document.querySelectorAll('.mtab').forEach(btn => btn.classList.toggle('active', btn.dataset.tab === manageTab));

  const isAi = manageTab === 'ai';
  const isTools = manageTab === 'aitools';
  const isData = manageTab === 'data';
  const isPanel = isAi || isTools || isData;

  manageListEl.style.display = isPanel ? 'none' : 'block';
  document.getElementById('catAddArea').style.display = isPanel ? 'none' : 'flex';
  document.getElementById('aiSettingsArea').style.display = isAi ? 'block' : 'none';
  document.getElementById('aiToolsArea').style.display = isTools ? 'block' : 'none';
  document.getElementById('dataSettingsArea').style.display = isData ? 'block' : 'none';

  if (isAi) {
    document.getElementById('apiKeyInput').value = localStorage.getItem(API_KEY_STORAGE) || '';
    document.getElementById('redactNamesInput').value = localStorage.getItem(REDACT_KEY) || '';
    document.getElementById('promptPolish').value = getPrompt('polish');
    document.getElementById('promptSubtask').value = getPrompt('subtask');
    document.getElementById('promptRemark').value = getPrompt('remark');
    document.getElementById('promptCorpus').value = getPrompt('corpus');
    document.getElementById('promptSummary').value = getPrompt('summary');
  }
}
document.getElementById('manageTabs').addEventListener('click', e => {
  const btn = e.target.closest('.mtab'); if (!btn) return;
  manageTab = btn.dataset.tab; renderManageTabs(); renderManageList();
});

document.getElementById('btnSaveApiKey').onclick = () => {
  const key = document.getElementById('apiKeyInput').value.trim();
  if (key) { localStorage.setItem(API_KEY_STORAGE, key); showToast('API Key 已保存', 'info', 2500); }
  else { localStorage.removeItem(API_KEY_STORAGE); showToast('API Key 已清除', 'info', 2500); }
  markSettingsSaved();       // 让「最近保存为准」的云端合并能把这次改动带上云
  scheduleCloudPush();
};
document.getElementById('btnSavePrompts').onclick = () => {
  savePrompt('polish', document.getElementById('promptPolish').value.trim());
  savePrompt('subtask', document.getElementById('promptSubtask').value.trim());
  savePrompt('remark', document.getElementById('promptRemark').value.trim());
  savePrompt('corpus', document.getElementById('promptCorpus').value.trim());
  savePrompt('summary', document.getElementById('promptSummary').value.trim());
  markSettingsSaved();
  if (fileHandle) saveToFile().catch(() => {});
  scheduleCloudPush();
  showToast('提示词已保存', 'info', 2500);
};
document.getElementById('btnSaveRedactNames').onclick = () => {
  setRedactNames(document.getElementById('redactNamesInput').value);
  markSettingsSaved();
  if (fileHandle) saveToFile().catch(() => {});
  scheduleCloudPush();
  showToast('不外发名单已保存，下次 AI 解析/月报就按这个名单遮人名。', 'info', 3500);
};

/* ================= 数据同步 ================= */
document.getElementById('btnExportJson').onclick = async () => {
  if (!window.showSaveFilePicker) { alert("请使用最新的 Edge 或 Chrome。"); return; }
  try {
    const handle = await window.showSaveFilePicker({
      suggestedName: `我的工作记录.json`,
      types: [{ description: 'JSON 数据文件', accept: { 'application/json': ['.json'] } }],
    });

    // 覆盖前检查：文件已有内容时先确认，并自动下载一份旧内容
    let previous = '';
    try { previous = await (await handle.getFile()).text(); } catch (e) { console.log(e); }
    if (previous.trim()) {
      const ok = confirm('所选文件里已有数据，继续将用当前页面的数据覆盖它。\n\n覆盖前会先下载一份旧内容到“下载”文件夹。确定继续？');
      if (!ok) return;
      try {
        const blob = new Blob([previous], { type: 'application/json' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `覆盖前备份_${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.json`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 2000);
      } catch (e) { console.log('备份下载失败', e); }
    }

    fileHandle = handle;
    pendingDataHandle = null;
    const db = await openDB();
    await setHandle(db, FILE_HANDLE_KEY, handle);
    const saved = await saveToFile();
    updateDataFileUI();
    showToast(saved ? '数据绑定成功，之后修改会自动保存。' : '已绑定，但写入失败，请重试。', saved ? 'info' : 'error', 4000);
  } catch (err) { console.log(err); }
};

// 浏览器重启后权限退回：点一下重新授权并把文件读回来（合并，不覆盖）
async function reconnectDataFile() {
  if (!pendingDataHandle) return;
  try {
    const p = await pendingDataHandle.requestPermission({ mode: 'readwrite' });
    if (p !== 'granted') { showToast('没有授权，数据文件仍未连接。', 'error', 4000); return; }
    fileHandle = pendingDataHandle; pendingDataHandle = null;
    await loadFromDataFile();
    saveData();
    refreshOptionSelects(); renderCalendar(); render();
    updateDataFileUI();
    showToast('已连接数据文件，并把它与当前记录合并了。', 'info', 4000);
  } catch (e) { showToast('重新授权失败：' + (e.message || e), 'error', 5000); }
}
document.getElementById('btnReconnectData').onclick = reconnectDataFile;
document.getElementById('dataFileBanner').onclick = reconnectDataFile;

// 断开绑定：本页面不再读写那个数据文件（文件本身不动）
document.getElementById('btnUnbindData').onclick = async () => {
  if (!confirm('断开后本页面不再读写这个数据文件（文件里的数据不受影响）。确定断开？')) return;
  fileHandle = null; pendingDataHandle = null;
  try { const db = await openDB(); await delHandle(db, FILE_HANDLE_KEY); } catch (e) { console.log(e); }
  updateDataFileUI();
  showToast('已断开数据文件绑定。', 'info', 3000);
};

document.getElementById('btnImportJson').onclick = () => document.getElementById('importFile').click();
document.getElementById('importFile').onchange = (e) => {
  const file = e.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = (event) => {
    try {
      const parsed = JSON.parse(event.target.result);
      // 兼容两种格式：旧版纯记录数组 / 新版带设置的对象
      let imported = null; let settingsApplied = false;
      if (Array.isArray(parsed)) {
        imported = normalizeRecords(parsed);
      } else if (parsed && typeof parsed === 'object' && Array.isArray(parsed.records)) {
        imported = normalizeRecords(parsed.records);
        settingsApplied = applySettingsFromFile({
          options: parsed.options, prompts: parsed.prompts, redactNames: parsed.redactNames
        });
      } else { alert('数据格式不正确'); return; }

      const existingIds = new Set(records.map(r => r.id));
      const existingKeys = new Set(records.map(r => recordKey(r)));
      let addedCount = 0;

      imported.forEach(newRec => {
        const key = recordKey(newRec);
        if (existingIds.has(newRec.id) || existingKeys.has(key)) return;
        records.push(newRec);
        existingIds.add(newRec.id);
        existingKeys.add(key);
        addedCount++;
      });

      const settingTip = settingsApplied ? '（文件里的类型/紧急/进度、提示词、不外发名单也已一并导入）' : '';
      if (addedCount > 0) {
        saveData(); renderCalendar(); refreshOptionSelects(); render();
        alert(`成功导入 ${addedCount} 条新数据！已跳过 ${imported.length - addedCount} 条重复记录。${settingTip}`);
      } else if (settingsApplied) {
        saveData(); refreshOptionSelects(); render();
        alert(`没有新记录（全部重复），但设置项已导入。${settingTip}`);
      } else {
        alert("未发现新数据（全部重复）。");
      }
    } catch (err) { alert('文件解析失败：' + err.message); }
  };
  reader.readAsText(file);
  e.target.value = '';
};

document.getElementById('btnExportExcel').onclick = () => {
  if (!records.length) { alert('无数据'); return; }
  if (typeof XLSX === 'undefined') { showToast('Excel 组件未加载（可能断网）。请联网后重试。', 'error', 6000); return; }
  const rows = records.map(r => ({
    '录入时间': fmt(r.created), '工作类型': r.category || '', '工作内容': r.title, '紧急程度': r.priority,
    '进度': r.progress, '工作完成时限': fmt(r.due), '备注': r.remark || '',
    '子任务': (r.subtasks || []).map(s => `${s.done ? '✓' : '○'} ${s.text}`).join('; '),
    '附件': (r.attachments || []).map(a => a.name).join('; ')
  }));
  const ws = XLSX.utils.json_to_sheet(rows); const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, '工作记录');
  XLSX.writeFile(wb, `工作记录_${todayStr()}.xlsx`);
};

function renderManageList() {
  if (manageTab === 'ai' || manageTab === 'aitools' || manageTab === 'data') return;
  manageListEl.innerHTML = options[manageTab].map((item, idx) => `<div class="cat-item"><span>${escapeHtml(item)}</span><button data-del-idx="${idx}">删除</button></div>`).join('');
  manageListEl.querySelectorAll('button[data-del-idx]').forEach(b => {
    b.onclick = () => {
      if (options[manageTab].length <= 1) { showToast('至少保留一项，不能全部删除。', 'error', 3000); return; }
      if (confirm('确定删除？')) {
        options[manageTab].splice(parseInt(b.dataset.delIdx), 1);
        saveSettings(); renderManageList(); refreshOptionSelects(); render();
      }
    };
  });
}
document.getElementById('btnAddItem').onclick = () => {
  const name = document.getElementById('newItemInput').value.trim(); if (!name) return;
  if (options[manageTab].includes(name)) { alert('已存在'); return; }
  options[manageTab].push(name); saveSettings(); document.getElementById('newItemInput').value = ''; renderManageList(); refreshOptionSelects(); render();
};
document.getElementById('btnCloseManage').onclick = () => manageModalMask.style.display = 'none';
// 点管理页灰色区域不再关闭（误点不再丢内容）；要关请点「关闭」或按 Esc

// 「⬆️ 更新到最新版」：带一个时间戳参数强制重新拉取网页（绕开 iOS 主屏缓存的旧 index.html）；
// 拿到新的 index.html 后，里面的 app.js/style.css 都带 ?v=版本号，就会连带取到最新的代码。
document.getElementById('btnForceUpdate').onclick = () => {
  const base = location.pathname + location.search;
  const sep = base.indexOf('?') >= 0 ? '&' : '?';
  const url = base + sep + '_r=' + Date.now();
  try { location.replace(url); } catch (e) { location.href = url; }
};

/* ================= 启动 ================= */
Promise.all([initDataFile(), initAttachDir(), initReportDir(), initPerfHandles()]).then(() => {
  refreshOptionSelects();
  renderCalendar(); restoreFilters(); render();
  initGiteeUI();
  checkDailyReminder();
}).catch(e => console.error('启动失败', e));

// 窗口宽度跨过 640px 时重画一次表格（窄屏与宽屏的列结构不同）
window.addEventListener('resize', () => {
  if (lastNarrow !== null && lastNarrow !== isNarrow()) render();
});
