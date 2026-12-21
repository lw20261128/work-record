/* ================= 基础变量与配置 ================= */
const OPT_KEY = 'work_options_v1';
const FILTER_KEY = 'work_filters_v1';
const FILE_HANDLE_KEY = 'work_file_handle_v1';
const ATTACH_DIR_KEY = 'work_attach_dir_handle';
const API_KEY_STORAGE = 'work_deepseek_api_key';
const LAST_LOGIN_KEY = 'work_last_login_date';
const RECORDS_KEY = 'work_records_v1';

const STATUS_DONE = '已完成';
const PRIORITY_CLASS = { '紧急': 'urgent', '一般': 'normal', '长期': 'longterm' };

const DEFAULT_PROMPTS = {
  polish: "你是一个职场助理。请把下面这段口语化的工作记录，润色成正式的、书面化的工作汇报语言，保持原意，直接输出润色后的文字，不要任何多余的解释：\n\n",
  summary: "你是一个专业的职场汇报助手。请根据以下按类型分组的数据，写一份月度总结。格式如下：\n【X月 工作分类汇报】\n1. [工作类型]\n* [核心成果]：...\n* [遗留问题]：...\n【下一步计划】\n* ...\n直接输出结果不要废话。数据：\n",
  corpus: ""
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
let attachDirHandle = null;
let currentAttachments = [];
let visibleIds = new Set();

let calYear = new Date().getFullYear();
let selMonth = savedFilters.selMonth ?? null;
let editingId = null;
let manageTab = 'category';
let selectedIds = new Set();
let summaryFilterActive = false;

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
function loadOptions() {
  try {
    const o = JSON.parse(localStorage.getItem(OPT_KEY));
    if (o && typeof o === 'object') {
      const out = {};
      ['category', 'priority', 'progress'].forEach(k => {
        out[k] = Array.isArray(o[k]) && o[k].length
          ? o[k].map(v => String(v)).filter(v => v)
          : DEFAULT_OPTIONS[k].slice();
      });
      // 状态常量被多处逻辑依赖，缺失时补回，避免“完成”按钮写入不存在的选项
      if (!out.progress.includes(STATUS_DONE)) out.progress.push(STATUS_DONE);
      return out;
    }
  } catch (e) { console.log('读取选项失败', e); }
  return JSON.parse(JSON.stringify(DEFAULT_OPTIONS));
}
function saveOptions(o) { localStorage.setItem(OPT_KEY, JSON.stringify(o)); }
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

async function readFileRecords() {
  if (!fileHandle) return null;
  try {
    const file = await fileHandle.getFile();
    const text = await file.text();
    if (!text.trim()) return null;
    const data = JSON.parse(text);
    return Array.isArray(data) ? normalizeRecords(data) : null;
  } catch (e) { console.error('读取数据文件失败', e); return null; }
}
async function saveToFile() {
  if (!fileHandle) return false;
  try {
    const writable = await fileHandle.createWritable();
    await writable.write(JSON.stringify(records, null, 2));
    await writable.close();
    return true;
  } catch (e) {
    console.error(e);
    showToast('写入数据文件失败，本次修改只存在浏览器缓存中：' + (e.message || e), 'error', 8000);
    return false;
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
        const fileRecords = await readFileRecords();
        const localRecords = readLocalRecords();
        // 文件比缓存旧时保留缓存，避免旧文件覆盖较新的编辑
        if (fileRecords && newestTs(localRecords) > newestTs(fileRecords)) {
          records = localRecords;
          showToast('浏览器缓存比数据文件更新，已保留缓存。建议用【数据与备份 → 绑定自动保存】写回文件。', 'error', 8000);
        } else if (fileRecords) {
          records = fileRecords;
        }
      }
    }
  } catch (e) { console.log('恢复数据文件失败', e); }
  if (!records.length) records = readLocalRecords();
}

function saveData() {
  try {
    localStorage.setItem(RECORDS_KEY, JSON.stringify(records));
  } catch (e) {
    console.error(e);
    showToast('浏览器缓存已满，本地副本未保存。请立即用【导出 Excel】或【绑定自动保存】做备份。', 'error', 10000);
  }
  saveToFile();
}

/* ================= 附件 ================= */
async function initAttachDir() {
  try {
    const db = await openDB();
    const savedHandle = await getHandle(db, ATTACH_DIR_KEY);
    if (savedHandle) {
      attachDirHandle = savedHandle;
      document.getElementById('btnOpenAttachFolder').style.display = 'inline-block';
    }
  } catch (e) { console.log(e); }
}
document.getElementById('btnOpenAttachFolder').addEventListener('click', async () => {
  if (!window.showDirectoryPicker) { alert('当前浏览器不支持目录访问，请使用 Edge 或 Chrome。'); return; }
  try {
    if (!attachDirHandle) {
      attachDirHandle = await window.showDirectoryPicker();
      const db = await openDB();
      await setHandle(db, ATTACH_DIR_KEY, attachDirHandle);
      document.getElementById('btnOpenAttachFolder').style.display = 'inline-block';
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
    document.getElementById('btnOpenAttachFolder').style.display = 'inline-block';
    showToast('附件库文件夹设置成功，以后点击右上角按钮即可打开。', 'info', 4000);
  } catch (e) { console.log('用户取消', e); }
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
        showToast('这个类型浏览器无法直接预览。请点右上角【📁 打开附件文件夹】定位到附件库后打开。', 'error', 7000);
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
  try {
    await navigator.clipboard.writeText(fileName);
    alert(`文件名已复制：\n${fileName}\n\n请点击网页右上角的【📁 打开附件文件夹】按钮，在搜索框粘贴（Ctrl+V）即可快速找到文件。`);
  } catch (err) { alert('复制文件名失败，请前往附件库手动寻找。'); }
}

/* ================= AI 功能核心 ================= */
async function callDeepSeek(promptText) {
  const apiKey = localStorage.getItem(API_KEY_STORAGE);
  if (!apiKey) { alert("请先在【管理】->【AI 设置】填入 Key！"); throw new Error("No Key"); }
  const res = await fetch('https://api.deepseek.com/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${apiKey}` },
    body: JSON.stringify({ model: "deepseek-chat", messages: [{ role: "user", content: promptText }], temperature: 0.3 })
  });
  if (!res.ok) {
    let msg = `请求失败（${res.status}）`;
    if (res.status === 401) msg = 'API Key 无效，请到【管理 → AI 设置】重新填写。';
    else if (res.status === 402) msg = 'DeepSeek 账户余额不足。';
    else if (res.status === 429) msg = '请求过于频繁，请稍后再试。';
    throw new Error(msg);
  }
  const data = await res.json();
  return data.choices[0].message.content.trim();
}

// AI 解析填表
document.getElementById('btnAiParseForm').addEventListener('click', async () => {
  const titleEl = document.getElementById('fTitle');
  const text = titleEl.value.trim();
  if (!text) { alert("请先输入内容！"); return; }
  const btn = document.getElementById('btnAiParseForm');
  btn.textContent = "解析中..."; btn.disabled = true;

  const availableCategories = options.category.join('、');
  const prompt = `你是一个智能解析助手。请从以下文本中提取工作信息，并返回严格的 JSON 格式（不要包含任何 markdown 代码块，直接输出 JSON 字符串）：
{
  "title": "提取或润色后的工作内容",
  "category": "从以下选项中选择最匹配的一个：${availableCategories}",
  "priority": "必须是：紧急、一般、长期 中的一个",
  "due": "识别出的具体日期，格式为 YYYY-MM-DD，如果没提到日期填 null",
  "remark": "提取到的其他补充说明，没有则填空"
}
待解析文本：\n\n${text}`;

  try {
    const result = await callDeepSeek(prompt);
    const jsonStr = result.replace(/```json/gi, '').replace(/```/g, '').trim();
    const data = JSON.parse(jsonStr);

    if (data.title) titleEl.value = data.title;
    if (data.category && options.category.includes(data.category)) document.getElementById('fCategory').value = data.category;
    if (data.priority && options.priority.includes(data.priority)) document.getElementById('fPriority').value = data.priority;
    if (data.due) document.getElementById('fDue').value = String(data.due).slice(0, 10);
    if (data.remark) document.getElementById('fRemark').value = data.remark;
  } catch (e) {
    alert("智能解析失败，可能是 AI 返回格式有误或网络异常。\n" + e.message);
  } finally {
    btn.textContent = "✨ 智能解析"; btn.disabled = false;
  }
});

// AI 润色
document.getElementById('btnAiPolishForm').addEventListener('click', async () => {
  const titleEl = document.getElementById('fTitle');
  const text = titleEl.value.trim();
  if (!text) { alert("请输入内容！"); return; }
  const btn = document.getElementById('btnAiPolishForm');
  btn.textContent = "处理中..."; btn.disabled = true;
  try {
    const result = await callDeepSeek(`${getPrompt('polish')}\n\n${text}`);
    titleEl.value = result;
  } catch (e) { alert(e.message); } finally { btn.textContent = "✨ AI 润色"; btn.disabled = false; }
});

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

  let promptPrefix = getPrompt('summary').replace('X月', targetMonth.replace('-', '年'));
  let corpus = getPrompt('corpus');
  if (corpus) promptPrefix += `\n\n【重要要求：请严格模仿以下我的历史汇报风格】：\n${corpus}\n\n`;

  const prompt = `${promptPrefix}数据：\n${JSON.stringify(grouped)}`;

  const btn = document.getElementById('btnGenerateSummary');
  btn.textContent = "生成中..."; btn.disabled = true;
  document.getElementById('summaryResultArea').style.display = 'block';
  try { document.getElementById('summaryResult').value = await callDeepSeek(prompt); } catch (e) { document.getElementById('summaryResult').value = e.message; }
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

  document.getElementById('btnBackToCurrent').style.display = (calYear === currentRealYear && selMonth === today.getMonth()) ? 'none' : 'inline-block';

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
  if (rec) { rec.progress = STATUS_DONE; saveData(); render(); document.getElementById('dailyReminderMask').style.display = 'none'; }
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

function renderSubtasksView(r) {
  const st = r.subtasks || []; if (!st.length) return '';
  const done = st.filter(s => s.done).length;
  const id = 'st_' + r.id;
  return `<div class="subtask-box"><span class="subtask-toggle" data-toggle="${id}">子任务 ${done}/${st.length} ▾</span><div class="subtask-list" id="${id}">${st.map(s => `<div class="subtask-item ${s.done ? 'done' : ''}"><input type="checkbox" data-stid="${s.id}" data-rid="${r.id}" ${s.done ? 'checked' : ''} /><span>${escapeHtml(s.text)}</span></div>`).join('')}</div></div>`;
}
function renderSubtasksEdit(r) {
  const st = r.subtasks || [];
  const rows = st.map(s => `<div class="subtask-item" data-strow="${s.id}"><input type="checkbox" class="st-done" ${s.done ? 'checked' : ''} /><input class="inline-input st-text" value="${escapeHtml(s.text)}" /><button class="btn danger" data-stdel="${s.id}" style="border:none;padding:2px 6px;">×</button></div>`).join('');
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

  tbody.innerHTML = '';
  document.getElementById('emptyTip').style.display = list.length ? 'none' : 'block';

  list.forEach(r => {
    const tr = document.createElement('tr');
    const ds = dueState(r);
    if (ds === 'overdue') tr.classList.add('overdue');
    if (ds === 'soon') tr.classList.add('soon');
    if (r.id === editingId) tr.classList.add('editing');

    if (r.id === editingId) {
      tr.innerHTML = `
        <td><input type="checkbox" class="row-check" data-id="${r.id}" ${selectedIds.has(r.id) ? 'checked' : ''} /></td>
        <td>${fmt(r.created)}</td>
        <td>${buildSelect(options.category, r.category)}</td>
        <td class="title-cell editing-title"><textarea class="inline-input inline-textarea" data-field="title" rows="3">${escapeHtml(r.title)}</textarea>${renderSubtasksEdit(r)}</td>
        <td>${buildSelect(options.priority, r.priority)}</td>
        <td>${buildSelect(options.progress, r.progress)}</td>
        <td><input class="inline-input" type="date" data-field="due" value="${r.due ? String(r.due).slice(0, 10) : ''}" /></td>
        <td class="title-cell editing-remark"><textarea class="inline-input inline-textarea" data-field="remark" rows="2">${escapeHtml(r.remark || '')}</textarea></td>
        <td><div class="row-actions"><button class="btn primary" data-act="save" data-id="${r.id}">保存</button><button class="btn" data-act="cancel" data-id="${r.id}">取消</button></div></td>
      `;
      tr.querySelectorAll('textarea.inline-textarea').forEach(autoGrow);
    } else {
      tr.innerHTML = `
        <td><input type="checkbox" class="row-check" data-id="${r.id}" ${selectedIds.has(r.id) ? 'checked' : ''} /></td>
        <td>${fmt(r.created)}</td>
        <td>${escapeHtml(r.category || '')}</td>
        <td class="title-cell">
          <div class="title-text">${escapeHtml(r.title)}</div>
          ${renderSubtasksView(r)}
          ${renderAttachmentsView(r)}
        </td>
        <td><span class="tag ${priorityClass(r.priority)}">${escapeHtml(r.priority)}</span></td>
        <td>${escapeHtml(r.progress)}</td>
        <td>${fmt(r.due)}</td>
        <td class="remark-cell">${escapeHtml(r.remark || '')}</td>
        <td><div class="row-actions"><button data-act="edit" data-id="${r.id}">编辑</button><button data-act="copy" data-id="${r.id}">复制</button>${r.progress !== STATUS_DONE ? `<button data-act="done" data-id="${r.id}">完成</button>` : ''}<button data-act="del" data-id="${r.id}" class="btn danger" style="border:none;">删除</button></div></td>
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
  records.push(normalizeRecord({ id: uid(), title: text, category: firstOf(options.category), priority: options.priority.includes('一般') ? '一般' : firstOf(options.priority), progress: firstOf(options.progress) || '未开始', due: getDefaultDueDate(), remark: '', subtasks: [], attachments: [], created: todayStr(), timestamp: Date.now() }));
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
  const cb = e.target.closest('input[type="checkbox"][data-stid]');
  if (cb) {
    const rec = records.find(r => r.id === cb.dataset.rid);
    if (rec) {
      const st = (rec.subtasks || []).find(s => s.id === cb.dataset.stid);
      if (st) {
        st.done = cb.checked; saveData();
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
  if (addBtn) { const rec = records.find(r => r.id === addBtn.dataset.stadd); if (rec) { collectSubtasksFromEditingRow(rec); rec.subtasks.push({ id: uid(), text: '', done: false }); saveData(); render(); } return; }
  const delBtn = e.target.closest('[data-stdel]');
  if (delBtn) { const rec = records.find(r => r.id === editingId); if (rec) { collectSubtasksFromEditingRow(rec); rec.subtasks = rec.subtasks.filter(s => s.id !== delBtn.dataset.stdel); saveData(); render(); } return; }

  const btn = e.target.closest('button[data-act]');
  if (!btn) return;
  const id = btn.dataset.id; const act = btn.dataset.act; const rec = records.find(r => r.id === id); if (!rec) return;

  if (act === 'edit') { editingId = id; render(); }
  else if (act === 'cancel') { editingId = null; render(); }
  else if (act === 'save') saveInline(id);
  else if (act === 'done') { rec.progress = STATUS_DONE; saveData(); render(); }
  else if (act === 'copy') { const newRec = { ...rec, id: uid(), progress: firstOf(options.progress), due: '', subtasks: (rec.subtasks || []).map(s => ({ id: uid(), text: s.text, done: false })), created: todayStr(), timestamp: Date.now() }; records.push(newRec); saveData(); render(); }
  else if (act === 'del') { if (confirm('确定删除？')) { records = records.filter(r => r.id !== id); selectedIds.delete(id); saveData(); render(); } }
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

/* ================= 弹窗与新增 ================= */
const modalMask = document.getElementById('modalMask');
const workForm = document.getElementById('workForm');

function openModal() {
  workForm.reset(); document.getElementById('fId').value = ''; document.getElementById('modalTitle').textContent = '新增工作';
  fillSelect(document.getElementById('fCategory'), options.category, firstOf(options.category));
  fillSelect(document.getElementById('fPriority'), options.priority, options.priority.includes('一般') ? '一般' : firstOf(options.priority));
  fillSelect(document.getElementById('fProgress'), options.progress, firstOf(options.progress) || '未开始');
  document.getElementById('fDue').value = getDefaultDueDate();
  currentAttachments = []; renderAttachmentList();
  modalMask.style.display = 'flex'; document.getElementById('fTitle').focus();
}
document.getElementById('btnCancel').onclick = () => modalMask.style.display = 'none';
modalMask.addEventListener('click', e => { if (e.target === modalMask) modalMask.style.display = 'none'; });

workForm.onsubmit = e => {
  e.preventDefault();
  const data = {
    title: document.getElementById('fTitle').value.trim(), category: document.getElementById('fCategory').value,
    priority: document.getElementById('fPriority').value, progress: document.getElementById('fProgress').value,
    due: document.getElementById('fDue').value, remark: document.getElementById('fRemark').value.trim(),
    subtasks: [], attachments: currentAttachments, created: todayStr(), timestamp: Date.now()
  };
  if (!data.title) return;

  // 静默查重逻辑（非阻塞，未配置 Key 时不发请求，避免弹窗打扰）
  const recentRecords = records.filter(r => String(r.title || '').includes(data.title.slice(0, 4)) || data.title.includes(String(r.title || '').slice(0, 4))).slice(0, 5);
  if (recentRecords.length > 0 && localStorage.getItem(API_KEY_STORAGE)) {
    const checkPrompt = `你是查重助手。新任务是："${data.title}"。历史类似任务有：${recentRecords.map(r => r.title).join('、')}。它们说的是同一件事吗？只回答“重复”或“不重复”。`;
    callDeepSeek(checkPrompt).then(res => {
      if (res.includes('重复') && !res.includes('不重复')) showToast('提示：这条新任务似乎与历史记录重复，请检查。', 'info', 5000);
    }).catch(() => {});
  }

  records.push(normalizeRecord({ id: uid(), ...data }));
  saveData(); modalMask.style.display = 'none'; renderCalendar(); render();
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
  const isPrompt = manageTab === 'prompt';
  const isData = manageTab === 'data';

  manageListEl.style.display = (isAi || isPrompt || isData) ? 'none' : 'block';
  document.getElementById('catAddArea').style.display = (isAi || isPrompt || isData) ? 'none' : 'flex';
  document.getElementById('aiSettingsArea').style.display = isAi ? 'block' : 'none';
  document.getElementById('promptSettingsArea').style.display = isPrompt ? 'block' : 'none';
  document.getElementById('dataSettingsArea').style.display = isData ? 'block' : 'none';

  if (isAi) document.getElementById('apiKeyInput').value = localStorage.getItem(API_KEY_STORAGE) || '';
  if (isPrompt) {
    document.getElementById('promptPolish').value = getPrompt('polish');
    document.getElementById('promptCorpus').value = getPrompt('corpus');
    document.getElementById('promptSummary').value = getPrompt('summary');
  }
}
document.getElementById('manageTabs').addEventListener('click', e => {
  const btn = e.target.closest('.mtab'); if (!btn) return;
  manageTab = btn.dataset.tab; renderManageTabs(); renderManageList();
});

document.getElementById('btnSaveApiKey').onclick = () => { localStorage.setItem(API_KEY_STORAGE, document.getElementById('apiKeyInput').value.trim()); showToast('API Key 已保存', 'info', 2500); };
document.getElementById('btnSavePrompts').onclick = () => {
  savePrompt('polish', document.getElementById('promptPolish').value.trim());
  savePrompt('corpus', document.getElementById('promptCorpus').value.trim());
  savePrompt('summary', document.getElementById('promptSummary').value.trim());
  showToast('提示词已保存', 'info', 2500);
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
    const db = await openDB();
    await setHandle(db, FILE_HANDLE_KEY, handle);
    const saved = await saveToFile();
    showToast(saved ? '数据绑定成功，之后修改会自动保存。' : '已绑定，但写入失败，请重试。', saved ? 'info' : 'error', 4000);
  } catch (err) { console.log(err); }
};

document.getElementById('btnImportJson').onclick = () => document.getElementById('importFile').click();
document.getElementById('importFile').onchange = (e) => {
  const file = e.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = (event) => {
    try {
      const parsed = JSON.parse(event.target.result);
      if (!Array.isArray(parsed)) { alert('数据格式不正确'); return; }
      const importedData = normalizeRecords(parsed);

      const existingIds = new Set(records.map(r => r.id));
      const existingKeys = new Set(records.map(r => recordKey(r)));
      let addedCount = 0;

      importedData.forEach(newRec => {
        const key = recordKey(newRec);
        if (existingIds.has(newRec.id) || existingKeys.has(key)) return;
        records.push(newRec);
        existingIds.add(newRec.id);
        existingKeys.add(key);
        addedCount++;
      });

      if (addedCount > 0) {
        saveData(); renderCalendar(); refreshOptionSelects(); render();
        alert(`成功导入 ${addedCount} 条新数据！已跳过 ${importedData.length - addedCount} 条重复记录。`);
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
  if (manageTab === 'ai' || manageTab === 'prompt' || manageTab === 'data') return;
  manageListEl.innerHTML = options[manageTab].map((item, idx) => `<div class="cat-item"><span>${escapeHtml(item)}</span><button data-del-idx="${idx}">删除</button></div>`).join('');
  manageListEl.querySelectorAll('button[data-del-idx]').forEach(b => {
    b.onclick = () => {
      if (options[manageTab].length <= 1) { showToast('至少保留一项，不能全部删除。', 'error', 3000); return; }
      if (confirm('确定删除？')) {
        options[manageTab].splice(parseInt(b.dataset.delIdx), 1);
        saveOptions(options); renderManageList(); refreshOptionSelects(); render();
      }
    };
  });
}
document.getElementById('btnAddItem').onclick = () => {
  const name = document.getElementById('newItemInput').value.trim(); if (!name) return;
  if (options[manageTab].includes(name)) { alert('已存在'); return; }
  options[manageTab].push(name); saveOptions(options); document.getElementById('newItemInput').value = ''; renderManageList(); refreshOptionSelects(); render();
};
document.getElementById('btnCloseManage').onclick = () => manageModalMask.style.display = 'none';
manageModalMask.addEventListener('click', e => { if (e.target === manageModalMask) manageModalMask.style.display = 'none'; });

/* ================= 启动 ================= */
Promise.all([initDataFile(), initAttachDir()]).then(() => {
  refreshOptionSelects();
  renderCalendar(); restoreFilters(); render();
  checkDailyReminder();
}).catch(e => console.error('启动失败', e));
