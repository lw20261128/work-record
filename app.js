/* ================= 基础变量与配置 ================= */
const OPT_KEY = 'work_options_v1';
const FILTER_KEY = 'work_filters_v1';
const FILE_HANDLE_KEY = 'work_file_handle_v1';
const ATTACH_DIR_KEY = 'work_attach_dir_handle';
const API_KEY_STORAGE = 'work_deepseek_api_key';
const LAST_LOGIN_KEY = 'work_last_login_date';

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

let calYear = new Date().getFullYear();
let selMonth = savedFilters.selMonth ?? null;
let editingId = null;
let manageTab = 'category';
let selectedIds = new Set();
let summaryFilterActive = false;

function getPrompt(type) { return localStorage.getItem(`work_prompt_${type}`) || DEFAULT_PROMPTS[type]; }
function savePrompt(type, text) { localStorage.setItem(`work_prompt_${type}`, text); }

function loadOptions() {
  try {
    const o = JSON.parse(localStorage.getItem(OPT_KEY));
    if (o && Array.isArray(o.category) && o.category.includes('以旧换新')) return o;
    return JSON.parse(JSON.stringify(DEFAULT_OPTIONS));
  } catch { return JSON.parse(JSON.stringify(DEFAULT_OPTIONS)); }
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

/* ================= 数据文件保存 ================= */
async function initDataFile() {
  try {
    const db = await openDB();
    const savedHandle = await getHandle(db, FILE_HANDLE_KEY);
    if (savedHandle) {
      const permission = await savedHandle.queryPermission({ mode: 'readwrite' });
      if (permission === 'granted') {
        fileHandle = savedHandle;
        await loadFromFile();
      }
    }
  } catch (e) { console.log("恢复数据文件失败", e); }
  if (!records.length) records = JSON.parse(localStorage.getItem('work_records_v1')) || [];
}
async function saveToFile() {
  if (!fileHandle) return;
  try {
    const writable = await fileHandle.createWritable();
    await writable.write(JSON.stringify(records, null, 2));
    await writable.close();
  } catch (e) { console.error(e); }
}
async function loadFromFile() {
  if (!fileHandle) return;
  try {
    const file = await fileHandle.getFile();
    const text = await file.text();
    if (text.trim()) records = JSON.parse(text);
  } catch (e) { console.error(e); }
}
function saveData() {
  localStorage.setItem('work_records_v1', JSON.stringify(records));
  saveToFile();
}

/* ================= 附件路径记忆 ================= */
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
  if (!window.showDirectoryPicker) { alert("浏览器不支持。"); return; }
  try {
    if (!attachDirHandle) {
      attachDirHandle = await window.showDirectoryPicker();
      const db = await openDB();
      await setHandle(db, ATTACH_DIR_KEY, attachDirHandle);
      document.getElementById('btnOpenAttachFolder').style.display = 'inline-block';
    } else {
      await window.showDirectoryPicker({ startIn: attachDirHandle });
    }
  } catch (e) { console.log("用户取消", e); }
});

document.getElementById('btnBindAttachDir').addEventListener('click', async () => {
  if (!window.showDirectoryPicker) { alert("浏览器不支持。"); return; }
  try {
    const dirHandle = await window.showDirectoryPicker();
    attachDirHandle = dirHandle;
    const db = await openDB();
    await setHandle(db, ATTACH_DIR_KEY, dirHandle);
    document.getElementById('btnOpenAttachFolder').style.display = 'inline-block';
    alert("附件库文件夹设置成功！以后点击右上角按钮即可打开。");
  } catch (e) { console.log("用户取消", e); }
});

async function handleFileInsert(file, isImage) {
  const reader = new FileReader();
  reader.onload = (e) => {
    currentAttachments.push({ name: file.name, originalName: file.name, isImage: isImage, base64: isImage ? e.target.result : '' });
    renderAttachmentList();
  };
  if (isImage) reader.readAsDataURL(file);
  else reader.onload(); 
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
  if(!list) return;
  list.innerHTML = currentAttachments.map((att, idx) => `
    <div class="attachment-item">
      ${att.isImage ? `<img src="${att.base64}" />` : `<div class="file-icon">📎</div><div class="file-name" title="${escapeHtml(att.originalName)}">${escapeHtml(att.originalName)}</div>`}
      <button type="button" class="btn-del-attach" data-att-del="${idx}">×</button>
    </div>
  `).join('');
  list.querySelectorAll('[data-del-attach]').forEach(btn => {
    btn.onclick = () => { currentAttachments.splice(parseInt(btn.dataset.attDel), 1); renderAttachmentList(); };
  });
}

/* ================= 工具函数 ================= */
function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }
function pad(n) { return String(n).padStart(2, '0'); }
function todayStr() { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}`; }
function getDefaultDueDate() { const d = new Date(); d.setDate(d.getDate() + 3); return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}`; }
function fmt(s) { return s ? String(s).slice(0, 10) : ''; }
function escapeHtml(s) {
  if (s == null) return '';
  return String(s).replace(/[&<>"']/g, m => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[m]));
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
  if (!r.due || r.progress === '已完成') return '';
  const end = dueEndTime(r.due);
  if (end === null) return '';
  const diff = end - Date.now();
  if (diff < 0) return 'overdue';
  if (diff <= 24 * 3600 * 1000) return 'soon';
  return '';
}

/* ================= 核心：打开附件 ================= */
async function openLocalAttachment(fileName) {
  try {
    await navigator.clipboard.writeText(fileName);
    alert(`文件名已复制：\n${fileName}\n\n请点击网页右上角的【📁 打开附件文件夹】按钮，在搜索框粘贴（Ctrl+V）即可快速找到文件。`);
  } catch (err) { alert("复制文件名失败，请前往附件库手动寻找。"); }
}
window.handleThumbClick = openLocalAttachment;

/* ================= AI 功能核心 ================= */
async function callDeepSeek(promptText) {
  const apiKey = localStorage.getItem(API_KEY_STORAGE);
  if (!apiKey) { alert("请先在【管理】->【AI 设置】填入 Key！"); throw new Error("No Key"); }
  const res = await fetch('https://api.deepseek.com/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${apiKey}` },
    body: JSON.stringify({ model: "deepseek-chat", messages: [{ role: "user", content: promptText }], temperature: 0.3 })
  });
  if (!res.ok) throw new Error("请求失败");
  const data = await res.json();
  return data.choices[0].message.content.trim();
}

// 【待办2】智能解析：明确与"AI 润色"分工——解析负责提取字段，润色只改标题。
// 解析结果只填入"空白字段"，不覆盖用户已手动填写的内容；title 可覆盖（解析核心目的）。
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
    const jsonStr = result.replace(/```json/g, '').replace(/```/g, '').trim();
    const data = JSON.parse(jsonStr);
    
    let filled = [];
    if (data.title) { titleEl.value = data.title; filled.push('内容'); }
    // 只填空白字段，避免覆盖用户已填内容
    const catEl = document.getElementById('fCategory');
    if (data.category && !catEl.value) { catEl.value = data.category; filled.push('类型'); }
    const priEl = document.getElementById('fPriority');
    if (data.priority && !priEl.value) { priEl.value = data.priority; filled.push('紧急程度'); }
    const dueEl = document.getElementById('fDue');
    if (data.due && !dueEl.value) { dueEl.value = data.due; filled.push('时限'); }
    const remarkEl = document.getElementById('fRemark');
    if (data.remark && !remarkEl.value.trim()) { remarkEl.value = data.remark; filled.push('备注'); }

    if (filled.length) {
      const bar = document.getElementById('summaryBar');
      bar.style.display = 'block';
      bar.innerHTML = `✨ 智能解析已填入：${filled.join('、')}（仅填充空白字段，未覆盖已填内容）`;
      bar.onclick = null;
      clearTimeout(window.__parseTimer);
      window.__parseTimer = setTimeout(() => {
        if (bar.innerHTML.includes('智能解析已填入')) { bar.style.display = 'none'; bar.innerHTML = ''; }
      }, 4000);
    }
  } catch (e) {
    alert("智能解析失败，可能是 AI 返回格式有误或网络异常。\n" + e.message);
  } finally {
    btn.textContent = "✨ 智能解析"; btn.disabled = false;
  }
});

// 【待办2】AI 润色：定位为"只润色标题"，不动其他字段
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

// 【新增功能3】AI 备注智能总结
document.getElementById('btnAiRemarkSummary')?.addEventListener('click', async () => {
  const remarkEl = document.getElementById('fRemark');
  const text = remarkEl.value.trim();
  if (!text) { alert('请先填写备注内容'); return; }
  if (!localStorage.getItem(API_KEY_STORAGE)) { alert('请先在【管理】->【AI 设置】填入 Key！'); return; }

  const btn = document.getElementById('btnAiRemarkSummary');
  btn.textContent = '总结中...'; btn.disabled = true;
  const prompt = `你是一个职场助理。请把下面这段备注浓缩成一句话（不超过 40 字），保持原意，直接输出结果，不要任何解释：\n\n${text}`;
  try {
    const result = await callDeepSeek(prompt);
    remarkEl.value = result;
  } catch (e) {
    alert('总结失败：' + e.message);
  } finally {
    btn.textContent = '✨ 总结备注'; btn.disabled = false;
  }
});

// AI 月度总结
const summaryMask = document.getElementById('aiSummaryMask');
document.getElementById('btnMonthlySummary').addEventListener('click', () => {
  const months = new Set(records.map(r => r.created ? r.created.slice(0, 7) : '').filter(m => m));
  months.add(todayStr().slice(0, 7));
  document.getElementById('summaryMonth').innerHTML = Array.from(months).sort().reverse().map(m => `<option value="${m}">${m.replace('-', '年')}月</option>`).join('');
  document.getElementById('summaryResultArea').style.display = 'none';
  summaryMask.style.display = 'flex';
});
document.getElementById('btnCloseSummary').addEventListener('click', () => summaryMask.style.display = 'none');
document.getElementById('btnGenerateSummary').addEventListener('click', async () => {
  const targetMonth = document.getElementById('summaryMonth').value;
  const targetRecords = records.filter(r => r.created.startsWith(targetMonth));
  if (!targetRecords.length) { alert("该月无记录"); return; }
  const grouped = {};
  targetRecords.forEach(r => {
    const cat = r.category || '未分类';
    if (!grouped[cat]) grouped[cat] = [];
    grouped[cat].push({ 内容: r.title, 进度: r.progress, 备注: r.remark, 子任务: (r.subtasks||[]).map(s => (s.done?'已':'未') + s.text).join('；') });
  });

  // 【新增功能4】个人范文库调用优化
  const monthLabel = targetMonth.replace('-', '年') + '月';
  let prompt = getPrompt('summary').replace('X月', monthLabel);
  const corpus = getPrompt('corpus').trim();
  const dataJson = JSON.stringify(grouped);

  if (corpus) {
    prompt = `你是一个专业的职场汇报助手。请严格模仿下面【范文】的语气、格式和行文风格，根据【当月数据】写一份 ${monthLabel} 的工作总结。

【范文】
${corpus}

【当月数据】
${dataJson}

【明确指令】
1. 语气、格式、段落结构必须模仿范文；
2. 内容必须来自当月数据，不得编造；
3. 直接输出总结正文，不要任何解释或前后缀。`;
  } else {
    prompt = `${prompt}\n\n数据：\n${dataJson}`;
  }

  const btn = document.getElementById('btnGenerateSummary');
  btn.textContent = "生成中..."; btn.disabled = true;
  document.getElementById('summaryResultArea').style.display = 'block';
  try { document.getElementById('summaryResult').value = await callDeepSeek(prompt); } catch (e) { document.getElementById('summaryResult').value = e.message; }
  btn.textContent = "开始生成"; btn.disabled = false;
});
document.getElementById('btnCopySummary').addEventListener('click', () => {
  navigator.clipboard.writeText(document.getElementById('summaryResult').value).then(() => alert("已复制！"));
});

/* ================= 日历与年份解耦 ================= */
const calMonthsEl = document.getElementById('calMonths');
const MONTH_NAMES = ['1月','2月','3月','4月','5月','6月','7月','8月','9月','10月','11月','12月'];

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
      persistFilters(); renderCalendar(); render();
    };
    calMonthsEl.appendChild(btn);
  });
  
  document.getElementById('calTip').textContent = selMonth === null 
    ? (calYear === currentRealYear ? '当前显示：全部工作事项' : `当前显示：全部工作事项 (日历选中${calYear}年)`)
    : `当前显示：${calYear}年${selMonth+1}月录入的工作`;
}

document.getElementById('btnYearPrev').onclick = () => { calYear--; selMonth = null; renderCalendar(); render(); };
document.getElementById('btnYearNext').onclick = () => { calYear++; selMonth = null; renderCalendar(); render(); };
document.getElementById('btnBackToCurrent').onclick = () => {
  calYear = new Date().getFullYear();
  selMonth = new Date().getMonth();
  renderCalendar(); render();
};

/* ================= 每日提醒 ================= */
function checkDailyReminder() {
  const today = todayStr();
  if (localStorage.getItem(LAST_LOGIN_KEY) === today) return;
  const dueTasks = records.filter(r => {
    if (r.progress === '已完成' || !r.due) return false;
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
              <td><span style="color:${String(r.due).slice(0,10) < today ? '#d92d20' : '#b54708'}">${fmt(r.due)}</span></td>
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
  if (rec) { rec.progress = '已完成'; saveData(); checkDailyReminder(); render(); document.getElementById('dailyReminderMask').style.display = 'none'; }
};
window.reminderEdit = function(id) {
  editingId = id;
  document.getElementById('dailyReminderMask').style.display = 'none';
  render();
};

/* ================= 数据过滤与渲染 ================= */
function renderStats() {
  const ym = todayStr().slice(0, 7);
  const monthRecords = records.filter(r => (r.created || '').startsWith(ym));
  document.getElementById('statsBar').innerHTML = 
    `<span>本月新增 <b>${monthRecords.length}</b></span><span>本月完成 <b>${monthRecords.filter(r=>r.progress==='已完成').length}</b></span>` +
    `<span>当前逾期 <b>${records.filter(r=>dueState(r)==='overdue').length}</b></span><span>全部记录 <b>${records.length}</b></span>`;
}
function persistFilters() { saveFilters({ search: document.getElementById('searchInput').value, alert: document.getElementById('filterAlert').value, progress: document.getElementById('filterProgress').value, priority: document.getElementById('filterPriority').value, category: document.getElementById('filterCategory').value, sortBy: document.getElementById('sortBy').value, selMonth: selMonth }); }
function restoreFilters() {
  if (savedFilters.search) document.getElementById('searchInput').value = savedFilters.search;
  if (savedFilters.alert) document.getElementById('filterAlert').value = savedFilters.alert;
  if (savedFilters.progress) document.getElementById('filterProgress').value = savedFilters.progress;
  if (savedFilters.priority) document.getElementById('filterPriority').value = savedFilters.priority;
  if (savedFilters.category) document.getElementById('filterCategory').value = savedFilters.category;
  // 【待办3】兼容旧缓存：旧 sortBy 为 created_* 时重置为 due_asc
  if (savedFilters.sortBy) {
    const valid = ['due_asc', 'priority'];
    document.getElementById('sortBy').value = valid.includes(savedFilters.sortBy) ? savedFilters.sortBy : 'due_asc';
  }
}
function fillAllFilterSelects() {
  fillFilterSelect('filterProgress', options.progress, '全部进度');
  fillFilterSelect('filterPriority', options.priority, '全部紧急程度');
  fillFilterSelect('filterCategory', options.category, '全部工作类型');
}
function fillFilterSelect(id, list, placeholder) {
  const el = document.getElementById(id);
  const cur = el.value;
  el.innerHTML = `<option value="">${placeholder}</option>` + list.map(o => `<option value="${escapeHtml(o)}">${escapeHtml(o)}</option>`).join('');
  if (list.includes(cur)) el.value = cur;
}

const tbody = document.getElementById('tableBody');
function priorityClass(p) { const idx = options.priority.indexOf(p); return ['urgent','normal','longterm'][idx] || 'normal'; }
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
  return `<div class="subtask-box">
    <div class="subtask-list open" id="edit_st_${r.id}">${rows}</div>
    <div style="margin-top:6px;display:flex;gap:6px;">
      <button class="btn" data-stadd="${r.id}" style="padding:3px 10px;font-size:12px;">+ 添加子任务</button>
      <button class="btn" data-stai="${r.id}" style="padding:3px 10px;font-size:12px;">✨ AI 拆解</button>
    </div>
  </div>`;
}
function renderAttachmentsView(r) {
  const atts = r.attachments || [];
  if (!atts.length) return '';
  const imgs = atts.filter(a => a.isImage).map(a => `<img src="${a.base64}" class="table-thumb" title="点击复制文件名" onclick="window.handleThumbClick('${a.name}')">`).join('');
  const files = atts.filter(a => !a.isImage).map(a => `<span class="table-file-tag" style="cursor:pointer;" title="点击复制文件名" onclick="window.handleThumbClick('${a.name}')">📎 ${escapeHtml(a.originalName)}</span>`).join('');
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
    if (selMonth !== null) {
      if (!r.created.startsWith(`${calYear}-${pad(selMonth+1)}`)) return false;
    }
    if (fAlert === 'overdue' && dueState(r) !== 'overdue') return false;
    if (fAlert === 'today' && String(r.due).slice(0,10) !== today) return false;
    if (summaryFilterActive && (dueState(r) !== 'overdue' && dueState(r) !== 'soon')) return false;
    if (fProgress && r.progress !== fProgress) return false;
    if (fPriority && r.priority !== fPriority) return false;
    if (fCategory && r.category !== fCategory) return false;
    if (kw && !(r.title + ' ' + (r.remark||'')).toLowerCase().includes(kw)) return false;
    return true;
  });

  const priOrder = {}; options.priority.forEach((p, i) => priOrder[p] = i);
  // 【待办3】排序只保留 时限 / 紧急程度，默认按录入时间新→旧兜底
  list.sort((a,b) => {
    if (sortBy === 'due_asc') return a.due ? (b.due ? a.due.localeCompare(b.due) : -1) : 1;
    if (sortBy === 'priority') return (priOrder[a.priority] ?? 99) - (priOrder[b.priority] ?? 99);
    return (b.created||'').localeCompare(a.created||'') || (b.timestamp || 0) - (a.timestamp || 0);
  });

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
        <td><input type="checkbox" class="row-check" data-id="${r.id}" ${selectedIds.has(r.id)?'checked':''} /></td>
        <td>${fmt(r.created)}</td>
        <td>${buildSelect(options.category, r.category)}</td>
        <td class="title-cell editing-title"><textarea class="inline-input inline-textarea" data-field="title" rows="3">${escapeHtml(r.title)}</textarea>${renderSubtasksEdit(r)}</td>
        <td>${buildSelect(options.priority, r.priority)}</td>
        <td>${buildSelect(options.progress, r.progress)}</td>
        <td><input class="inline-input" type="date" data-field="due" value="${r.due ? String(r.due).slice(0,10) : ''}" /></td>
        <td class="title-cell editing-remark"><textarea class="inline-input inline-textarea" data-field="remark" rows="2">${escapeHtml(r.remark || '')}</textarea></td>
        <td><div class="row-actions"><button class="btn primary" data-act="save" data-id="${r.id}">保存</button><button class="btn" data-act="cancel" data-id="${r.id}">取消</button></div></td>
      `;
      tr.querySelectorAll('textarea.inline-textarea').forEach(autoGrow);
    } else {
      tr.innerHTML = `
        <td><input type="checkbox" class="row-check" data-id="${r.id}" ${selectedIds.has(r.id)?'checked':''} /></td>
        <td>${fmt(r.created)}</td>
        <td>${escapeHtml(r.category || '')}</td>
        <td class="title-cell">
          <div>${escapeHtml(r.title)}</div>
          ${renderSubtasksView(r)}
          ${renderAttachmentsView(r)}
        </td>
        <td><span class="tag ${priorityClass(r.priority)}">${escapeHtml(r.priority)}</span></td>
        <td>${escapeHtml(r.progress)}</td>
        <td>${fmt(r.due)}</td>
        <td class="remark-cell">${escapeHtml(r.remark || '')}</td>
        <td><div class="row-actions"><button data-act="edit" data-id="${r.id}">编辑</button><button data-act="copy" data-id="${r.id}">复制</button>${r.progress !== '已完成' ? `<button data-act="done" data-id="${r.id}">完成</button>` : ''}<button data-act="del" data-id="${r.id}" class="btn danger" style="border:none;">删除</button></div></td>
      `;
    }
    tbody.appendChild(tr);
  });

  fillAllFilterSelects();
  updateBatchBar();
  renderStats();
  
  const overdue = records.filter(r => dueState(r) === 'overdue').length;
  const soon = records.filter(r => dueState(r) === 'soon').length;
  const bar = document.getElementById('summaryBar');
  if (overdue === 0 && soon === 0) bar.style.display = 'none';
  else {
    bar.style.display = 'block';
    bar.innerHTML = `⚠️ 当前有 <b>${overdue}</b> 条已逾期，<b>${soon}</b> 条 24 小时内到期。点击此处快速筛选。`;
    bar.onclick = () => { summaryFilterActive = !summaryFilterActive; render(); };
  }
}

function updateBatchBar() {
  const bar = document.getElementById('batchBar');
  if (selectedIds.size > 0) { bar.style.display = 'flex'; document.getElementById('batchCount').textContent = `已选 ${selectedIds.size} 条`; } 
  else bar.style.display = 'none';
  document.getElementById('checkAll').checked = false;
}

document.getElementById('checkAll').onchange = (e) => {
  if (e.target.checked) tbody.querySelectorAll('input.row-check').forEach(cb => { cb.checked = true; selectedIds.add(cb.dataset.id); });
  else { selectedIds.clear(); tbody.querySelectorAll('input.row-check').forEach(cb => cb.checked = false); }
  updateBatchBar();
};
tbody.addEventListener('change', e => {
  const cb = e.target.closest('input.row-check');
  if (cb) { if (cb.checked) selectedIds.add(cb.dataset.id); else selectedIds.delete(cb.dataset.id); updateBatchBar(); }
});
document.getElementById('btnBatchDone').onclick = () => { if (selectedIds.size && confirm(`将选中的 ${selectedIds.size} 条标记为已完成？`)) { records.forEach(r => { if (selectedIds.has(r.id)) r.progress = '已完成'; }); saveData(); selectedIds.clear(); render(); } };
document.getElementById('btnBatchDel').onclick = () => { if (selectedIds.size && confirm(`确定删除选中的 ${selectedIds.size} 条？`)) { records = records.filter(r => !selectedIds.has(r.id)); saveData(); selectedIds.clear(); render(); } };
document.getElementById('btnBatchClear').onclick = () => { selectedIds.clear(); tbody.querySelectorAll('input.row-check').forEach(cb => cb.checked = false); updateBatchBar(); };

document.getElementById('btnAdd').onclick = () => openModal();
document.getElementById('btnManage').onclick = openManage;
document.getElementById('btnQuickSave').onclick = quickSave;
document.getElementById('quickInput').onkeydown = e => { if (e.key === 'Enter') quickSave(); };

function quickSave() {
  const input = document.getElementById('quickInput'); const text = input.value.trim(); if (!text) return;
  records.push({ id: uid(), title: text, category: firstOf(options.category), priority: options.priority.includes('一般') ? '一般' : firstOf(options.priority), progress: firstOf(options.progress) || '未开始', due: getDefaultDueDate(), remark: '', subtasks: [], attachments: [], created: todayStr(), timestamp: Date.now() });
  saveData(); input.value = ''; renderCalendar(); render();
}

tbody.addEventListener('click', e => {
  const toggle = e.target.closest('[data-toggle]');
  if (toggle) { document.getElementById(toggle.dataset.toggle).classList.toggle('open'); return; }
  const cb = e.target.closest('input[type="checkbox"][data-stid]');
  if (cb) { const rec = records.find(r => r.id === cb.dataset.rid); if (rec) { const st = (rec.subtasks||[]).find(s => s.id === cb.dataset.stid); if (st) { st.done = cb.checked; saveData(); } } return; }
  
  const addBtn = e.target.closest('[data-stadd]');
  if (addBtn) { const rec = records.find(r => r.id === addBtn.dataset.stadd); if (rec) { collectSubtasksFromEditingRow(rec); rec.subtasks.push({ id: uid(), text: '', done: false }); saveData(); render(); } return; }

  const aiBtn = e.target.closest('[data-stai]');
  if (aiBtn) {
    const rec = records.find(r => r.id === aiBtn.dataset.stai);
    if (!rec) return;
    const titleText = (tbody.querySelector('tr.editing [data-field="title"]')?.value || rec.title || '').trim();
    if (!titleText) { alert('请先填写主任务标题'); return; }
    if (!localStorage.getItem(API_KEY_STORAGE)) { alert('请先在【管理】->【AI 设置】填入 Key！'); return; }

    aiBtn.textContent = '拆解中...'; aiBtn.disabled = true;
    const prompt = `你是任务拆解助手。请把下面这个工作任务拆解成 3-5 个可执行的子任务，只返回严格的 JSON 数组（不要 markdown 代码块），格式：["子任务1","子任务2","子任务3"]。任务：${titleText}`;

    callDeepSeek(prompt).then(res => {
      const jsonStr = res.replace(/```json/g, '').replace(/```/g, '').trim();
      const arr = JSON.parse(jsonStr);
      if (!Array.isArray(arr) || !arr.length) throw new Error('返回格式有误');
      collectSubtasksFromEditingRow(rec);
      const existingTexts = new Set((rec.subtasks || []).map(s => s.text.trim()).filter(Boolean));
      arr.forEach(t => {
        const text = String(t).trim();
        if (text && !existingTexts.has(text)) {
          rec.subtasks.push({ id: uid(), text, done: false });
          existingTexts.add(text);
        }
      });
      saveData();
      render();
    }).catch(err => {
      alert('AI 拆解失败：' + err.message);
      aiBtn.textContent = '✨ AI 拆解'; aiBtn.disabled = false;
    });
    return;
  }

  const delBtn = e.target.closest('[data-stdel]');
  if (delBtn) { const rec = records.find(r => r.id === editingId); if (rec) { collectSubtasksFromEditingRow(rec); rec.subtasks = rec.subtasks.filter(s => s.id !== delBtn.dataset.stdel); saveData(); render(); } return; }

  const btn = e.target.closest('button[data-act]');
  if (!btn) return;
  const id = btn.dataset.id; const act = btn.dataset.act; const rec = records.find(r => r.id === id); if (!rec) return;

  if (act === 'edit') { editingId = id; render(); }
  else if (act === 'cancel') { editingId = null; render(); }
  else if (act === 'save') saveInline(id);
  else if (act === 'done') { rec.progress = '已完成'; saveData(); render(); }
  else if (act === 'copy') { const newRec = { ...rec, id: uid(), progress: firstOf(options.progress), due: '', subtasks: (rec.subtasks||[]).map(s => ({ id: uid(), text: s.text, done: false })), created: todayStr(), timestamp: Date.now() }; records.push(newRec); saveData(); render(); }
  else if (act === 'del') { if (confirm('确定删除？')) { records = records.filter(r => r.id !== id); selectedIds.delete(id); saveData(); render(); } }
});

function saveInline(id) {
  const tr = tbody.querySelector('tr.editing'); if (!tr) return;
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

['searchInput','filterAlert','filterProgress','filterPriority','filterCategory','sortBy'].forEach(id => {
  document.getElementById(id).addEventListener('input', () => { persistFilters(); render(); });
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

  records.push({ id: uid(), ...data });
  saveData(); modalMask.style.display = 'none'; renderCalendar(); render();

  (function silentDupCheck(newTitle) {
    if (!localStorage.getItem(API_KEY_STORAGE)) return;
    const recent = records.filter(r => r.title !== newTitle).slice(-10).map(r => r.title);
    if (!recent.length) return;
    const checkPrompt = `你是查重助手。新任务是："${newTitle}"。历史任务有：${recent.join('、')}。它们说的是同一件事吗？只回答"重复"或"不重复"。`;
    callDeepSeek(checkPrompt).then(res => {
      const isDup = res.includes('重复') && !res.includes('不重复');
      if (!isDup) return;
      const bar = document.getElementById('summaryBar');
      bar.style.display = 'block';
      bar.innerHTML = `⚠️ 提示：这条新任务似乎与历史记录有重复，请检查。`;
      bar.onclick = null;
      clearTimeout(window.__dupTimer);
      window.__dupTimer = setTimeout(() => {
        if (bar.innerHTML.includes('提示')) { bar.style.display = 'none'; bar.innerHTML = ''; }
      }, 5000);
    }).catch(() => {});
  })(data.title);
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

document.getElementById('btnSaveApiKey').onclick = () => { localStorage.setItem(API_KEY_STORAGE, document.getElementById('apiKeyInput').value.trim()); alert("API Key 已保存！"); };
document.getElementById('btnSavePrompts').onclick = () => {
  savePrompt('polish', document.getElementById('promptPolish').value.trim());
  savePrompt('corpus', document.getElementById('promptCorpus').value.trim());
  savePrompt('summary', document.getElementById('promptSummary').value.trim());
  alert("提示词已保存！");
};

/* ================= 数据同步 ================= */
document.getElementById('btnExportJson').onclick = async () => {
  if (!window.showSaveFilePicker) { alert("请使用最新的 Edge 或 Chrome。"); return; }
  try {
    const handle = await window.showSaveFilePicker({
      suggestedName: `我的工作记录.json`,
      types: [{ description: 'JSON 数据文件', accept: {'application/json': ['.json']} }],
    });
    fileHandle = handle;
    const db = await openDB();
    await setHandle(db, FILE_HANDLE_KEY, handle);
    await saveToFile();
    alert("数据绑定成功！以后修改将自动保存。");
  } catch (err) { console.log(err); }
};

document.getElementById('btnImportJson').onclick = () => document.getElementById('importFile').click();
document.getElementById('importFile').onchange = (e) => {
  const file = e.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = (event) => {
    try {
      const importedData = JSON.parse(event.target.result);
      if (!Array.isArray(importedData)) { alert('数据格式不正确'); return; }
      const existingIds = new Set(records.map(r => r.id));
      let addedCount = 0;
      importedData.forEach(newRec => {
        if (!existingIds.has(newRec.id)) { records.push(newRec); addedCount++; }
      });
      if (addedCount > 0) {
        saveData(); renderCalendar(); fillAllFilterSelects(); render();
        alert(`成功导入 ${addedCount} 条新数据！已跳过 ${importedData.length - addedCount} 条重复记录。`);
      } else { alert("未发现新数据（全部重复）。"); }
    } catch (err) { alert('文件解析失败：' + err.message); }
  };
  reader.readAsText(file);
  e.target.value = '';
};

document.getElementById('btnExportExcel').onclick = () => {
  if (!records.length) { alert('无数据'); return; }
  const rows = records.map(r => ({
    '录入时间': fmt(r.created), '工作类型': r.category || '', '工作内容': r.title, '紧急程度': r.priority,
    '进度': r.progress, '工作完成时限': fmt(r.due), '备注': r.remark || '',
    '子任务': (r.subtasks||[]).map(s => `${s.done ? '✓' : '○'} ${s.text}`).join('; '),
    '附件': (r.attachments||[]).map(a => a.name).join('; ')
  }));
  const ws = XLSX.utils.json_to_sheet(rows); const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, '工作记录');
  XLSX.writeFile(wb, `工作记录_${todayStr()}.xlsx`);
};

function renderManageList() {
  if (manageTab === 'ai' || manageTab === 'prompt' || manageTab === 'data') return;
  manageListEl.innerHTML = options[manageTab].map((item, idx) => `<div class="cat-item"><span>${escapeHtml(item)}</span><button data-del-idx="${idx}">删除</button></div>`).join('');
  manageListEl.querySelectorAll('button[data-del-idx]').forEach(b => {
    b.onclick = () => { if (confirm('确定删除？')) { options[manageTab].splice(parseInt(b.dataset.delIdx), 1); saveOptions(options); renderManageList(); renderCalendar(); render(); } };
  });
}
document.getElementById('btnAddItem').onclick = () => {
  const name = document.getElementById('newItemInput').value.trim(); if (!name) return;
  if (options[manageTab].includes(name)) { alert('已存在'); return; }
  options[manageTab].push(name); saveOptions(options); document.getElementById('newItemInput').value = ''; renderManageList(); renderCalendar(); render();
};
document.getElementById('btnCloseManage').onclick = () => manageModalMask.style.display = 'none';
manageModalMask.addEventListener('click', e => { if (e.target === manageModalMask) manageModalMask.style.display = 'none'; });

/* ================= 启动 ================= */
Promise.all([initDataFile(), initAttachDir()]).then(() => {
  renderCalendar(); restoreFilters(); render();
  checkDailyReminder();
});