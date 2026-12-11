/* ================= 基础变量与配置 ================= */
const OPT_KEY = 'work_options_v1';
const FILTER_KEY = 'work_filters_v1';
const FILE_HANDLE_KEY = 'work_file_handle_v1';
const API_KEY_STORAGE = 'work_deepseek_api_key';

// 已更新为你的专属工作类型和简化进度
const DEFAULT_OPTIONS = {
  category: ['以旧换新', '资金划付', '审计', '费用结算', '项目开发', '直连平台'],
  priority: ['紧急', '一般', '长期'],
  progress: ['未开始', '进行中', '已完成'],
};

let records = [];
let options = loadOptions();
let savedFilters = loadFilters();
let fileHandle = null;

let calYear = new Date().getFullYear();
let selMonth = savedFilters.selMonth ?? null;
let editingId = null;
let manageTab = 'category';
let selectedIds = new Set();
let summaryFilterActive = false;

function loadOptions() {
  try {
    const o = JSON.parse(localStorage.getItem(OPT_KEY));
    if (o && Array.isArray(o.category) && Array.isArray(o.priority) && Array.isArray(o.progress)) return o;
    return JSON.parse(JSON.stringify(DEFAULT_OPTIONS));
  } catch { return JSON.parse(JSON.stringify(DEFAULT_OPTIONS)); }
}
function saveOptions(o) { localStorage.setItem(OPT_KEY, JSON.stringify(o)); }
function loadFilters() {
  try { return JSON.parse(localStorage.getItem(FILTER_KEY)) || {}; } catch { return {}; }
}
function saveFilters(f) { localStorage.setItem(FILTER_KEY, JSON.stringify(f)); }

/* ================= 自动保存到本地文件逻辑 ================= */
async function initFileSystem() {
  try {
    const db = await openDB();
    const savedHandle = await getHandle(db, FILE_HANDLE_KEY);
    if (savedHandle) {
      const permission = await savedHandle.queryPermission({ mode: 'readwrite' });
      if (permission === 'granted') {
        fileHandle = savedHandle;
        await loadFromFile();
        return;
      }
    }
  } catch (e) { console.log("恢复文件绑定失败", e); }
  records = JSON.parse(localStorage.getItem('work_records_v1')) || [];
  render();
}

document.getElementById('btnExportJson').addEventListener('click', async () => {
  if (!window.showSaveFilePicker) {
    alert("您的浏览器不支持自动保存，请使用最新的 Edge 或 Chrome。");
    return;
  }
  try {
    const handle = await window.showSaveFilePicker({
      suggestedName: `我的工作记录.json`,
      types: [{ description: 'JSON 数据文件', accept: {'application/json': ['.json']} }],
    });
    fileHandle = handle;
    const db = await openDB();
    await setHandle(db, FILE_HANDLE_KEY, handle);
    await saveToFile();
    alert("绑定成功！以后每次修改都会自动保存到这个文件里。");
  } catch (err) {
    console.log("用户取消或报错", err);
  }
});

async function saveToFile() {
  if (!fileHandle) return;
  try {
    const writable = await fileHandle.createWritable();
    await writable.write(JSON.stringify(records, null, 2));
    await writable.close();
  } catch (e) { console.error("自动保存到文件失败：", e); }
}

async function loadFromFile() {
  if (!fileHandle) return;
  try {
    const file = await fileHandle.getFile();
    const text = await file.text();
    if (text.trim()) records = JSON.parse(text);
  } catch (e) { console.error("从文件读取失败：", e); }
}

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

function saveData() {
  localStorage.setItem('work_records_v1', JSON.stringify(records));
  saveToFile();
}

/* ================= 手动导入逻辑 ================= */
document.getElementById('btnImportJson').addEventListener('click', () => {
  document.getElementById('importFile').click();
});
document.getElementById('importFile').addEventListener('change', (e) => {
  const file = e.target.files[0];
  if (!file) return;
  const reader = new FileReader();
  reader.onload = (event) => {
    try {
      const importedData = JSON.parse(event.target.result);
      if (Array.isArray(importedData)) {
        if (confirm('导入将覆盖当前所有数据，确定吗？')) {
          records = importedData;
          saveData();
          renderCalendar();
          fillAllFilterSelects();
          render();
          alert('导入成功！');
        }
      } else {
        alert('数据格式不正确，必须是数组');
      }
    } catch (err) {
      alert('文件解析失败：' + err.message);
    }
  };
  reader.readAsText(file);
  e.target.value = '';
});

/* ================= 工具函数 ================= */
function uid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 7); }
function pad(n) { return String(n).padStart(2, '0'); }
function todayStr() {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())}`;
}
function fmt(s) { return s ? String(s).slice(0, 10) : ''; }
function escapeHtml(s) {
  if (s == null) return '';
  return String(s).replace(/[&<>"']/g, m => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[m]));
}
function autoGrow(el) {
  el.style.height = 'auto';
  el.style.height = el.scrollHeight + 'px';
  el.addEventListener('input', () => {
    el.style.height = 'auto';
    el.style.height = el.scrollHeight + 'px';
  });
}
function firstOf(arr) { return arr && arr.length ? arr[0] : ''; }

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

/* ================= AI 辅助逻辑 ================= */
async function callDeepSeek(promptText) {
  const apiKey = localStorage.getItem(API_KEY_STORAGE);
  if (!apiKey) {
    alert("请先在【管理】->【AI 设置】中填入你的 DeepSeek API Key！");
    throw new Error("No API Key");
  }
  const res = await fetch('https://api.deepseek.com/chat/completions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${apiKey}`
    },
    body: JSON.stringify({
      model: "deepseek-chat",
      messages: [{ role: "user", content: promptText }],
      temperature: 0.3
    })
  });
  if (!res.ok) {
    const err = await res.json();
    throw new Error(err.error?.message || "请求失败");
  }
  const data = await res.json();
  return data.choices[0].message.content.trim();
}

// 弹窗内的 AI 润色
document.getElementById('btnAiPolishForm').addEventListener('click', async () => {
  const titleEl = document.getElementById('fTitle');
  const text = titleEl.value.trim();
  if (!text) { alert("请先输入工作内容！"); return; }
  
  const btn = document.getElementById('btnAiPolishForm');
  btn.textContent = "处理中...";
  btn.disabled = true;

  try {
    const prompt = `你是一个职场助理。请把下面这段口语化的工作记录，润色成正式的、书面化的工作汇报语言，保持原意，直接输出润色后的文字，不要任何多余的解释：\n\n${text}`;
    const result = await callDeepSeek(prompt);
    titleEl.value = result;
  } catch (e) {
    alert("AI 润色失败：" + e.message);
  } finally {
    btn.textContent = "✨ AI 润色";
    btn.disabled = false;
  }
});

// 月度总结逻辑
const summaryMask = document.getElementById('aiSummaryMask');
const summaryMonthSelect = document.getElementById('summaryMonth');

document.getElementById('btnMonthlySummary').addEventListener('click', () => {
  // 动态填充月份选择器
  const months = new Set();
  records.forEach(r => { if(r.created) months.add(r.created.slice(0, 7)); });
  const nowMonth = todayStr().slice(0, 7);
  months.add(nowMonth); // 至少保证有当前月
  
  summaryMonthSelect.innerHTML = Array.from(months).sort().reverse().map(m => 
    `<option value="${m}">${m.replace('-', '年')}月</option>`
  ).join('');

  document.getElementById('summaryResultArea').style.display = 'none';
  summaryMask.style.display = 'flex';
});

document.getElementById('btnCloseSummary').addEventListener('click', () => { summaryMask.style.display = 'none'; });

document.getElementById('btnGenerateSummary').addEventListener('click', async () => {
  const targetMonth = summaryMonthSelect.value;
  const targetRecords = records.filter(r => r.created.startsWith(targetMonth));
  
  if (targetRecords.length === 0) { alert("该月没有工作记录，无法生成总结。"); return; }

  // 按工作类型分组打包数据
  const grouped = {};
  targetRecords.forEach(r => {
    const cat = r.category || '未分类';
    if (!grouped[cat]) grouped[cat] = [];
    grouped[cat].push({
      内容: r.title,
      进度: r.progress,
      备注: r.remark || '',
      子任务: (r.subtasks||[]).map(s => (s.done ? '已完成-' : '未完成-') + s.text).join('；')
    });
  });

  const dataStr = JSON.stringify(grouped, null, 2);
  const prompt = `你是一个专业的职场汇报助手。请根据以下我这个月的按类型分组的工作数据，写一份月度工作总结。
要求：直接输出总结正文，不要包含任何“好的，为你总结如下”等废话。严格按照以下格式输出：
【${targetMonth.replace('-', '年')}月 工作分类汇报】

1. [工作类型名称]
* [核心成果/进展]：提炼该类型下已完成或重要的工作内容。
* [常规/日常处理]：归纳该类型下的日常事务。
* [遗留问题]：若有逾期未完成的事项，提取出来。

（如果有多个工作类型，请依次写出 2、3...）

【下一步工作计划】
* 根据当前数据中进度不是“已完成”的事项，自动提取提炼为下月计划。

这是我的数据：
${dataStr}`;

  const btn = document.getElementById('btnGenerateSummary');
  btn.textContent = "AI 正在生成中...";
  btn.disabled = true;
  document.getElementById('summaryResultArea').style.display = 'block';
  document.getElementById('summaryResult').value = "请稍候，正在总结...";

  try {
    const result = await callDeepSeek(prompt);
    document.getElementById('summaryResult').value = result;
  } catch (e) {
    document.getElementById('summaryResult').value = "生成失败：" + e.message;
  } finally {
    btn.textContent = "开始生成";
    btn.disabled = false;
  }
});

document.getElementById('btnCopySummary').addEventListener('click', () => {
  const text = document.getElementById('summaryResult').value;
  navigator.clipboard.writeText(text).then(() => {
    alert("已复制到剪贴板！");
  });
});


/* ================= 日历与筛选 ================= */
const calMonthsEl = document.getElementById('calMonths');
const calTipEl = document.getElementById('calTip');
const MONTH_NAMES = ['1月','2月','3月','4月','5月','6月','7月','8月','9月','10月','11月','12月'];

function renderCalendar() {
  const today = new Date();
  const todayMonth = today.getMonth();
  calMonthsEl.innerHTML = '';
  MONTH_NAMES.forEach((name, idx) => {
    const btn = document.createElement('button');
    btn.className = 'cal-btn';
    btn.textContent = name;
    if (idx === todayMonth && calYear === today.getFullYear()) btn.classList.add('today');
    if (selMonth === idx) btn.classList.add('active');
    btn.addEventListener('click', () => {
      selMonth = (selMonth === idx) ? null : idx;
      persistFilters();
      renderCalendar(); render();
    });
    calMonthsEl.appendChild(btn);
  });
  calTipEl.textContent = selMonth === null ? '当前显示：全部工作事项' : `当前显示：${calYear}年${selMonth+1}月录入的工作`;
}

function persistFilters() {
  saveFilters({
    search: document.getElementById('searchInput').value,
    progress: document.getElementById('filterProgress').value,
    priority: document.getElementById('filterPriority').value,
    category: document.getElementById('filterCategory').value,
    sortBy: document.getElementById('sortBy').value,
    selMonth: selMonth,
  });
}
function restoreFilters() {
  if (savedFilters.search) document.getElementById('searchInput').value = savedFilters.search;
  if (savedFilters.progress) document.getElementById('filterProgress').value = savedFilters.progress;
  if (savedFilters.priority) document.getElementById('filterPriority').value = savedFilters.priority;
  if (savedFilters.category) document.getElementById('filterCategory').value = savedFilters.category;
  if (savedFilters.sortBy) document.getElementById('sortBy').value = savedFilters.sortBy;
}
function fillAllFilterSelects() {
  fillFilterSelect('filterProgress', options.progress, '全部进度');
  fillFilterSelect('filterPriority', options.priority, '全部紧急程度');
  fillFilterSelect('filterCategory', options.category, '全部工作类型');
}
function fillFilterSelect(id, list, placeholder) {
  const el = document.getElementById(id);
  const cur = el.value;
  el.innerHTML = `<option value="">${placeholder}</option>` +
    list.map(o => `<option value="${escapeHtml(o)}">${escapeHtml(o)}</option>`).join('');
  if (list.includes(cur)) el.value = cur;
}

/* ================= 统计与汇总 ================= */
function renderStats() {
  const now = new Date();
  const ym = `${now.getFullYear()}-${pad(now.getMonth()+1)}`;
  const monthRecords = records.filter(r => (r.created || '').slice(0,7) === ym);
  const newCount = monthRecords.length;
  const doneCount = monthRecords.filter(r => r.progress === '已完成').length;
  const overdueCount = records.filter(r => dueState(r) === 'overdue').length;

  document.getElementById('statsBar').innerHTML =
    `<span>本月新增 <b>${newCount}</b></span>` +
    `<span>本月完成 <b>${doneCount}</b></span>` +
    `<span>当前逾期 <b>${overdueCount}</b></span>` +
    `<span>全部记录 <b>${records.length}</b></span>`;
}
function renderSummary() {
  const bar = document.getElementById('summaryBar');
  const overdue = records.filter(r => dueState(r) === 'overdue').length;
  const soon = records.filter(r => dueState(r) === 'soon').length;
  if (overdue === 0 && soon === 0) { bar.style.display = 'none'; return; }
  bar.style.display = 'block';
  bar.innerHTML = `⚠️ 当前有 <b>${overdue}</b> 条已逾期，<b>${soon}</b> 条 24 小时内到期。点击此处快速筛选。`;
  bar.onclick = () => { summaryFilterActive = !summaryFilterActive; render(); };
}

/* ================= 表格渲染 ================= */
const tbody = document.getElementById('tableBody');
const emptyTip = document.getElementById('emptyTip');

function priorityClass(p) {
  const idx = options.priority.indexOf(p);
  return ['urgent','normal','longterm'][idx] || 'normal';
}
function buildSelect(list, selected) {
  return `<select class="inline-input">${list.map(o =>
    `<option value="${escapeHtml(o)}"${o === selected ? ' selected' : ''}>${escapeHtml(o)}</option>`
  ).join('')}</select>`;
}
function renderSubtasksView(r) {
  const st = r.subtasks || [];
  if (!st.length) return '';
  const done = st.filter(s => s.done).length;
  const id = 'st_' + r.id;
  const items = st.map(s => `
    <div class="subtask-item ${s.done ? 'done' : ''}">
      <input type="checkbox" data-stid="${s.id}" data-rid="${r.id}" ${s.done ? 'checked' : ''} />
      <span>${escapeHtml(s.text)}</span>
    </div>
  `).join('');
  return `
    <div class="subtask-box">
      <span class="subtask-toggle" data-toggle="${id}">子任务 ${done}/${st.length} ▾</span>
      <div class="subtask-list" id="${id}">${items}</div>
    </div>
  `;
}
function renderSubtasksEdit(r) {
  const st = r.subtasks || [];
  const rows = st.map(s => `
    <div class="subtask-item" data-strow="${s.id}">
      <input type="checkbox" class="st-done" ${s.done ? 'checked' : ''} />
      <input class="inline-input st-text" value="${escapeHtml(s.text)}" />
      <button class="btn danger" data-stdel="${s.id}" style="border:none;padding:2px 6px;">×</button>
    </div>
  `).join('');
  return `
    <div class="subtask-box">
      <div class="subtask-list open" id="edit_st_${r.id}">${rows}</div>
      <button class="btn" data-stadd="${r.id}" style="margin-top:6px;padding:3px 10px;font-size:12px;">+ 添加子任务</button>
    </div>
  `;
}
function collectSubtasksFromEditingRow(rec) {
  const tr = tbody.querySelector('tr.editing');
  if (!tr) return;
  const newSubs = [];
  tr.querySelectorAll('[data-strow]').forEach(row => {
    const textEl = row.querySelector('.st-text');
    const doneEl = row.querySelector('.st-done');
    const id = row.dataset.strow;
    const text = textEl ? textEl.value.trim() : '';
    newSubs.push({ id, text, done: doneEl ? doneEl.checked : false });
  });
  rec.subtasks = newSubs;
}

function render() {
  const kw = document.getElementById('searchInput').value.trim().toLowerCase();
  const fProgress = document.getElementById('filterProgress').value;
  const fPriority = document.getElementById('filterPriority').value;
  const fCategory = document.getElementById('filterCategory').value;
  const sortBy = document.getElementById('sortBy').value;

  let list = records.filter(r => {
    if (selMonth !== null) {
      const c = r.created || '';
      if (parseInt(c.slice(0,4),10) !== calYear) return false;
      if (parseInt(c.slice(5,7),10) - 1 !== selMonth) return false;
    }
    if (summaryFilterActive) {
      const ds = dueState(r);
      if (ds !== 'overdue' && ds !== 'soon') return false;
    }
    if (fProgress && r.progress !== fProgress) return false;
    if (fPriority && r.priority !== fPriority) return false;
    if (fCategory && r.category !== fCategory) return false;
    if (kw) {
      const text = (r.title + ' ' + (r.remark||'') + ' ' + (r.subtasks||[]).map(s=>s.text).join(' ')).toLowerCase();
      if (!text.includes(kw)) return false;
    }
    return true;
  });

  const priOrder = {};
  options.priority.forEach((p, i) => priOrder[p] = i);
  list.sort((a,b) => {
    switch (sortBy) {
      case 'created_asc': 
        return (a.created||'').localeCompare(b.created||'') || (a.timestamp || 0) - (b.timestamp || 0);
      case 'due_asc':
        if (!a.due) return 1; if (!b.due) return -1;
        return a.due.localeCompare(b.due);
      case 'priority': return (priOrder[a.priority] ?? 99) - (priOrder[b.priority] ?? 99);
      default: 
        const dateComp = (b.created||'').localeCompare(a.created||'');
        if (dateComp !== 0) return dateComp;
        return (b.timestamp || 0) - (a.timestamp || 0);
    }
  });

  tbody.innerHTML = '';
  emptyTip.style.display = list.length ? 'none' : 'block';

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
        <td class="title-cell editing-title">
          <textarea class="inline-input inline-textarea" data-field="title" rows="3">${escapeHtml(r.title)}</textarea>
          ${renderSubtasksEdit(r)}
        </td>
        <td>${buildSelect(options.priority, r.priority)}</td>
        <td>${buildSelect(options.progress, r.progress)}</td>
        <td><input class="inline-input" type="date" data-field="due" value="${r.due ? String(r.due).slice(0,10) : ''}" /></td>
        <td class="title-cell editing-remark">
          <textarea class="inline-input inline-textarea" data-field="remark" rows="2">${escapeHtml(r.remark || '')}</textarea>
        </td>
        <td>
          <div class="row-actions">
            <button class="btn primary" data-act="save" data-id="${r.id}">保存</button>
            <button class="btn" data-act="cancel" data-id="${r.id}">取消</button>
          </div>
        </td>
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
        </td>
        <td><span class="tag ${priorityClass(r.priority)}">${escapeHtml(r.priority)}</span></td>
        <td>${escapeHtml(r.progress)}</td>
        <td>${fmt(r.due)}</td>
        <td class="remark-cell">${escapeHtml(r.remark || '')}</td>
        <td>
          <div class="row-actions">
            <button data-act="edit" data-id="${r.id}">编辑</button>
            <button data-act="copy" data-id="${r.id}">复制</button>
            ${r.progress !== '已完成' ? `<button data-act="done" data-id="${r.id}">完成</button>` : ''}
            <button data-act="del" data-id="${r.id}" class="btn danger" style="border:none;">删除</button>
          </div>
        </td>
      `;
    }
    tbody.appendChild(tr);
  });

  fillAllFilterSelects();
  updateBatchBar();
  renderStats();
  renderSummary();
}

function updateBatchBar() {
  const bar = document.getElementById('batchBar');
  if (selectedIds.size > 0) {
    bar.style.display = 'flex';
    document.getElementById('batchCount').textContent = `已选 ${selectedIds.size} 条`;
  } else {
    bar.style.display = 'none';
  }
  const all = document.getElementById('checkAll');
  if (all) all.checked = false;
}

document.getElementById('checkAll').addEventListener('change', e => {
  const checked = e.target.checked;
  if (checked) {
    tbody.querySelectorAll('input.row-check').forEach(cb => {
      cb.checked = true;
      selectedIds.add(cb.dataset.id);
    });
  } else {
    selectedIds.clear();
    tbody.querySelectorAll('input.row-check').forEach(cb => cb.checked = false);
  }
  updateBatchBar();
});

tbody.addEventListener('change', e => {
  const cb = e.target.closest('input.row-check');
  if (cb) {
    if (cb.checked) selectedIds.add(cb.dataset.id);
    else selectedIds.delete(cb.dataset.id);
    updateBatchBar();
  }
});

document.getElementById('btnBatchDone').addEventListener('click', () => {
  if (!selectedIds.size) return;
  if (!confirm(`将选中的 ${selectedIds.size} 条进度改为已完成？`)) return;
  records.forEach(r => {
    if (selectedIds.has(r.id)) { r.progress = '已完成'; }
  });
  saveData();
  selectedIds.clear();
  render();
});

document.getElementById('btnBatchDel').addEventListener('click', () => {
  if (!selectedIds.size) return;
  if (!confirm(`确定删除选中的 ${selectedIds.size} 条记录？`)) return;
  records = records.filter(r => !selectedIds.has(r.id));
  saveData();
  selectedIds.clear();
  render();
});

document.getElementById('btnBatchClear').addEventListener('click', () => {
  selectedIds.clear();
  tbody.querySelectorAll('input.row-check').forEach(cb => cb.checked = false);
  updateBatchBar();
});

document.getElementById('btnAdd').addEventListener('click', () => openModal());
document.getElementById('btnExportExcel').addEventListener('click', exportExcel);
document.getElementById('btnManage').addEventListener('click', openManage);

document.getElementById('btnQuickSave').addEventListener('click', quickSave);
document.getElementById('quickInput').addEventListener('keydown', e => {
  if (e.key === 'Enter') quickSave();
});
function quickSave() {
  const input = document.getElementById('quickInput');
  const text = input.value.trim();
  if (!text) return;
  records.push({
    id: uid(),
    title: text,
    category: firstOf(options.category),
    priority: options.priority.includes('一般') ? '一般' : firstOf(options.priority),
    progress: firstOf(options.progress) || '未开始',
    due: '',
    remark: '',
    subtasks: [],
    created: todayStr(),
    timestamp: Date.now()
  });
  saveData();
  input.value = '';
  renderCalendar(); render();
}

tbody.addEventListener('click', e => {
  const toggle = e.target.closest('[data-toggle]');
  if (toggle) {
    const box = document.getElementById(toggle.dataset.toggle);
    if (box) box.classList.toggle('open');
    return;
  }
  const cb = e.target.closest('input[type="checkbox"][data-stid]');
  if (cb) {
    const rec = records.find(r => r.id === cb.dataset.rid);
    if (rec) {
      const st = (rec.subtasks||[]).find(s => s.id === cb.dataset.stid);
      if (st) { st.done = cb.checked; saveData(); }
    }
    return;
  }
  const addBtn = e.target.closest('[data-stadd]');
  if (addBtn) {
    const rec = records.find(r => r.id === addBtn.dataset.stadd);
    if (rec) {
      collectSubtasksFromEditingRow(rec);
      rec.subtasks = rec.subtasks || [];
      rec.subtasks.push({ id: uid(), text: '', done: false });
      saveData();
      render();
    }
    return;
  }
  const delBtn = e.target.closest('[data-stdel]');
  if (delBtn) {
    const recId = tbody.querySelector('tr.editing') ? editingId : null;
    if (recId) {
      const rec = records.find(r => r.id === recId);
      if (rec) {
        collectSubtasksFromEditingRow(rec);
        rec.subtasks = (rec.subtasks||[]).filter(s => s.id !== delBtn.dataset.stdel);
        saveData();
        render();
      }
    }
    return;
  }
  const btn = e.target.closest('button[data-act]');
  if (!btn) return;
  const id = btn.dataset.id;
  const act = btn.dataset.act;
  const rec = records.find(r => r.id === id);
  if (!rec) return;

  if (act === 'edit') { editingId = id; render(); }
  else if (act === 'cancel') { editingId = null; render(); }
  else if (act === 'save') saveInline(id);
  else if (act === 'done') { rec.progress = '已完成'; saveData(); render(); }
  else if (act === 'copy') {
    const newRec = {
      id: uid(),
      title: rec.title,
      category: rec.category,
      priority: rec.priority,
      progress: firstOf(options.progress) || '未开始',
      due: '',
      remark: rec.remark || '',
      subtasks: (rec.subtasks||[]).map(s => ({ id: uid(), text: s.text, done: false })),
      created: todayStr(),
      timestamp: Date.now()
    };
    records.push(newRec);
    saveData();
    render();
  }
  else if (act === 'del') {
    if (confirm('确定删除这条工作记录吗？')) {
      records = records.filter(r => r.id !== id);
      selectedIds.delete(id);
      saveData(); render();
    }
  }
});

function saveInline(id) {
  const tr = tbody.querySelector('tr.editing');
  if (!tr) return;
  const rec = records.find(r => r.id === id);
  if (!rec) return;

  const selects = tr.querySelectorAll('select.inline-input');
  const category = selects[0]?.value;
  const priority = selects[1]?.value;
  const progress = selects[2]?.value;

  const titleEl = tr.querySelector('[data-field="title"]');
  const dueEl = tr.querySelector('[data-field="due"]');
  const remarkEl = tr.querySelector('[data-field="remark"]');
  if (!titleEl.value.trim()) { alert('工作内容不能为空'); titleEl.focus(); return; }

  rec.title = titleEl.value.trim();
  rec.category = category;
  rec.priority = priority;
  rec.progress = progress;
  rec.due = dueEl.value;
  rec.remark = remarkEl.value.trim();

  const newSubs = [];
  tr.querySelectorAll('[data-strow]').forEach(row => {
    const textEl = row.querySelector('.st-text');
    const doneEl = row.querySelector('.st-done');
    const id = row.dataset.strow;
    const text = textEl.value.trim();
    if (text) newSubs.push({ id, text, done: doneEl.checked });
  });
  rec.subtasks = newSubs;

  saveData();
  editingId = null;
  render();
}

['searchInput','filterProgress','filterPriority','filterCategory','sortBy'].forEach(id => {
  document.getElementById(id).addEventListener('input', () => {
    persistFilters();
    render();
  });
});

const modalMask = document.getElementById('modalMask');
const workForm = document.getElementById('workForm');

function fillSelect(el, list, selected) {
  el.innerHTML = list.map(o =>
    `<option value="${escapeHtml(o)}"${o === selected ? ' selected' : ''}>${escapeHtml(o)}</option>`
  ).join('');
}

function openModal() {
  workForm.reset();
  document.getElementById('fId').value = '';
  document.getElementById('modalTitle').textContent = '新增工作';

  fillSelect(document.getElementById('fCategory'), options.category, firstOf(options.category));
  fillSelect(document.getElementById('fPriority'), options.priority, options.priority.includes('一般') ? '一般' : firstOf(options.priority));
  fillSelect(document.getElementById('fProgress'), options.progress, firstOf(options.progress) || '未开始');

  modalMask.style.display = 'flex';
  document.getElementById('fTitle').focus();
}
function closeModal() { modalMask.style.display = 'none'; }

document.getElementById('btnCancel').addEventListener('click', closeModal);
modalMask.addEventListener('click', e => { if (e.target === modalMask) closeModal(); });

workForm.addEventListener('submit', e => {
  e.preventDefault();
  const data = {
    title: document.getElementById('fTitle').value.trim(),
    category: document.getElementById('fCategory').value,
    priority: document.getElementById('fPriority').value,
    progress: document.getElementById('fProgress').value,
    due: document.getElementById('fDue').value,
    remark: document.getElementById('fRemark').value.trim(),
    subtasks: [],
    created: todayStr(),
    timestamp: Date.now()
  };
  if (!data.title) return;

  records.push({ id: uid(), ...data });
  saveData();
  closeModal();
  renderCalendar(); render();
});

/* ================= 管理面板与 AI 设置 ================= */
const manageModalMask = document.getElementById('manageModalMask');
const manageListEl = document.getElementById('manageList');
const aiSettingsArea = document.getElementById('aiSettingsArea');
const catAddArea = document.getElementById('catAddArea');

function openManage() {
  manageTab = 'category';
  renderManageTabs();
  renderManageList();
  manageModalMask.style.display = 'flex';
}
function renderManageTabs() {
  document.querySelectorAll('.mtab').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.tab === manageTab);
  });
  
  if (manageTab === 'ai') {
    manageListEl.style.display = 'none';
    catAddArea.style.display = 'none';
    aiSettingsArea.style.display = 'block';
    document.getElementById('apiKeyInput').value = localStorage.getItem(API_KEY_STORAGE) || '';
  } else {
    manageListEl.style.display = 'block';
    catAddArea.style.display = 'flex';
    aiSettingsArea.style.display = 'none';
  }
}
document.getElementById('manageTabs').addEventListener('click', e => {
  const btn = e.target.closest('.mtab');
  if (!btn) return;
  manageTab = btn.dataset.tab;
  renderManageTabs();
  renderManageList();
});

document.getElementById('btnSaveApiKey').addEventListener('click', () => {
  const key = document.getElementById('apiKeyInput').value.trim();
  if (key && !key.startsWith('sk-')) {
    alert("Key 格式似乎不对，通常以 sk- 开头。");
  }
  localStorage.setItem(API_KEY_STORAGE, key);
  alert("API Key 已保存在本地浏览器！");
});

function renderManageList() {
  if (manageTab === 'ai') return;
  const list = options[manageTab];
  manageListEl.innerHTML = list.map((item, idx) => `
    <div class="cat-item">
      <span>${escapeHtml(item)}</span>
      <button data-del-idx="${idx}">删除</button>
    </div>
  `).join('');
  manageListEl.querySelectorAll('button[data-del-idx]').forEach(b => {
    b.addEventListener('click', () => {
      const idx = parseInt(b.dataset.delIdx, 10);
      const name = options[manageTab][idx];
      if (confirm(`删除“${name}”？（已用该值的旧记录会保留原值）`)) {
        options[manageTab].splice(idx, 1);
        saveOptions(options);
        renderManageList();
        renderCalendar(); render();
      }
    });
  });
}
document.getElementById('btnAddItem').addEventListener('click', () => {
  const input = document.getElementById('newItemInput');
  const name = input.value.trim();
  if (!name) return;
  if (options[manageTab].includes(name)) { alert('选项已存在'); return; }
  options[manageTab].push(name);
  saveOptions(options);
  input.value = '';
  renderManageList();
  renderCalendar(); render();
});
document.getElementById('btnCloseManage').addEventListener('click', () => {
  manageModalMask.style.display = 'none';
});
manageModalMask.addEventListener('click', e => {
  if (e.target === manageModalMask) manageModalMask.style.display = 'none';
});

/* ================= 导出 Excel ================= */
function exportExcel() {
  if (!records.length) { alert('暂无数据可导出'); return; }
  const rows = records.map(r => ({
    '录入时间': fmt(r.created),
    '工作类型': r.category || '',
    '工作内容': r.title,
    '紧急程度': r.priority,
    '进度': r.progress,
    '工作完成时限': fmt(r.due),
    '备注': r.remark || '',
    '子任务': (r.subtasks||[]).map(s => `${s.done ? '✓' : '○'} ${s.text}`).join('; '),
  }));
  const ws = XLSX.utils.json_to_sheet(rows);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, '工作记录');
  const d = new Date();
  const name = `工作记录_${d.getFullYear()}${pad(d.getMonth()+1)}${pad(d.getDate())}.xlsx`;
  XLSX.writeFile(wb, name);
}

/* ================= 启动 ================= */
initFileSystem().then(() => {
  renderCalendar();
  restoreFilters();
  render();
});