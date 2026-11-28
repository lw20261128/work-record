/* ================= Supabase 配置 ================= */
const SUPABASE_URL = 'https://izujvkrcgsnwmceegfqb.supabase.co';
const SUPABASE_KEY = 'sb_publishable_S2fuRpo9L1v52MjWbB-Wwg_gX4whTFW';
const sb = supabase.createClient(SUPABASE_URL, SUPABASE_KEY);

const OPT_KEY = 'work_options_v1';
const FILTER_KEY = 'work_filters_v1';
const DEFAULT_OPTIONS = {
  category: ['行政', '业务', '临时事务'],
  status: ['待办', '进行中', '已完成'],
  priority: ['紧急', '一般', '长期'],
  progress: ['未开始', '进行中', '过半', '基本完成', '已完成'],
};

let records = [];
let options = loadOptions();
let savedFilters = loadFilters();
let currentUser = null;
let authMode = 'login';

let calYear = new Date().getFullYear();
let selMonth = savedFilters.selMonth ?? null;
let editingId = null;
let manageTab = 'category';
let selectedIds = new Set();
let summaryFilterActive = false;

function loadOptions() {
  try {
    const o = JSON.parse(localStorage.getItem(OPT_KEY));
    if (o && Array.isArray(o.category) && Array.isArray(o.status) && Array.isArray(o.priority) && Array.isArray(o.progress)) return o;
    return JSON.parse(JSON.stringify(DEFAULT_OPTIONS));
  } catch { return JSON.parse(JSON.stringify(DEFAULT_OPTIONS)); }
}
function saveOptions(o) { localStorage.setItem(OPT_KEY, JSON.stringify(o)); }
function loadFilters() {
  try { return JSON.parse(localStorage.getItem(FILTER_KEY)) || {}; } catch { return {}; }
}
function saveFilters(f) { localStorage.setItem(FILTER_KEY, JSON.stringify(f)); }

/* ================= 工具 ================= */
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
  if (!r.due || r.status === '已完成') return '';
  const end = dueEndTime(r.due);
  if (end === null) return '';
  const diff = end - Date.now();
  if (diff < 0) return 'overdue';
  if (diff <= 24 * 3600 * 1000) return 'soon';
  return '';
}

/* ================= 登录/注册 ================= */
const authScreen = document.getElementById('authScreen');
const appScreen = document.getElementById('appScreen');
const authForm = document.getElementById('authForm');
const authMsg = document.getElementById('authMsg');
const authSub = document.getElementById('authSub');
const btnAuthSubmit = document.getElementById('btnAuthSubmit');
const btnToggleAuth = document.getElementById('btnToggleAuth');

btnToggleAuth.addEventListener('click', () => {
  authMode = authMode === 'login' ? 'signup' : 'login';
  if (authMode === 'login') {
    authSub.textContent = '登录后使用';
    btnAuthSubmit.textContent = '登录';
    btnToggleAuth.textContent = '没有账号？注册';
  } else {
    authSub.textContent = '注册新账号';
    btnAuthSubmit.textContent = '注册';
    btnToggleAuth.textContent = '已有账号？登录';
  }
  authMsg.textContent = '';
});

authForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const email = document.getElementById('authEmail').value.trim();
  const password = document.getElementById('authPassword').value;
  authMsg.className = 'auth-msg';
  authMsg.textContent = '处理中…';
  btnAuthSubmit.disabled = true;
  try {
    if (authMode === 'login') {
      const { error } = await sb.auth.signInWithPassword({ email, password });
      if (error) throw error;
    } else {
      const { error } = await sb.auth.signUp({ email, password });
      if (error) throw error;
      authMsg.className = 'auth-msg ok';
      authMsg.textContent = '注册成功，正在登录…';
    }
  } catch (err) {
    authMsg.className = 'auth-msg error';
    authMsg.textContent = err.message || '操作失败';
  } finally {
    btnAuthSubmit.disabled = false;
  }
});

document.getElementById('btnLogout').addEventListener('click', async () => {
  await sb.auth.signOut();
});

sb.auth.onAuthStateChange(async (event, session) => {
  if (session && session.user) {
    currentUser = session.user;
    authScreen.style.display = 'none';
    appScreen.style.display = 'block';
    await loadRecords();
    renderCalendar();
    fillAllFilterSelects();
    restoreFilters();
    render();
  } else {
    currentUser = null;
    records = [];
    authScreen.style.display = 'flex';
    appScreen.style.display = 'none';
  }
});

/* ================= Supabase 数据读写 ================= */
async function loadRecords() {
  const { data, error } = await sb.from('works').select('*').order('created_at', { ascending: false });
  if (error) { console.error(error); alert('加载数据失败：' + error.message); return; }
  records = (data || []).map(rowToRec);
}
function rowToRec(row) {
  return {
    id: row.id,
    title: row.title || '',
    category: row.category || '',
    status: row.status || '',
    priority: row.priority || '',
    progress: row.progress || '',
    due: row.due || '',
    remark: row.remark || '',
    subtasks: Array.isArray(row.subtasks) ? row.subtasks : [],
    created: row.created || '',
    created_at: row.created_at,
  };
}
function recToRow(rec) {
  return {
    title: rec.title,
    category: rec.category,
    status: rec.status,
    priority: rec.priority,
    progress: rec.progress,
    due: rec.due || null,
    remark: rec.remark,
    subtasks: rec.subtasks || [],
    created: rec.created || todayStr(),
  };
}
async function insertRecord(rec) {
  const { data, error } = await sb.from('works').insert([{ ...recToRow(rec), user_id: currentUser.id }]).select();
  if (error) { alert('新增失败：' + error.message); return null; }
  return rowToRec(data[0]);
}
async function updateRecord(rec) {
  const { error } = await sb.from('works').update(recToRow(rec)).eq('id', rec.id);
  if (error) { alert('保存失败：' + error.message); return false; }
  return true;
}
async function deleteRecord(id) {
  const { error } = await sb.from('works').delete().eq('id', id);
  if (error) { alert('删除失败：' + error.message); return false; }
  return true;
}
async function deleteRecords(ids) {
  const { error } = await sb.from('works').delete().in('id', ids);
  if (error) { alert('批量删除失败：' + error.message); return false; }
  return true;
}
async function markDoneRecords(ids) {
  const { error } = await sb.from('works').update({ status: '已完成', progress: '已完成' }).in('id', ids);
  if (error) { alert('批量更新失败：' + error.message); return false; }
  return true;
}

/* ================= 日历 ================= */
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
  calTipEl.textContent = selMonth === null
    ? '当前显示：全部工作事项'
    : `当前显示：${calYear}年${selMonth+1}月录入的工作`;
}

function persistFilters() {
  saveFilters({
    search: document.getElementById('searchInput').value,
    status: document.getElementById('filterStatus').value,
    priority: document.getElementById('filterPriority').value,
    category: document.getElementById('filterCategory').value,
    sortBy: document.getElementById('sortBy').value,
    selMonth: selMonth,
  });
}
function restoreFilters() {
  if (savedFilters.search) document.getElementById('searchInput').value = savedFilters.search;
  if (savedFilters.status) document.getElementById('filterStatus').value = savedFilters.status;
  if (savedFilters.priority) document.getElementById('filterPriority').value = savedFilters.priority;
  if (savedFilters.category) document.getElementById('filterCategory').value = savedFilters.category;
  if (savedFilters.sortBy) document.getElementById('sortBy').value = savedFilters.sortBy;
}
function fillAllFilterSelects() {
  fillFilterSelect('filterStatus', options.status, '全部状态');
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

/* ================= 统计 + 汇总 ================= */
function renderStats() {
  const now = new Date();
  const ym = `${now.getFullYear()}-${pad(now.getMonth()+1)}`;
  const monthRecords = records.filter(r => (r.created || '').slice(0,7) === ym);
  const newCount = monthRecords.length;
  const doneCount = monthRecords.filter(r => r.status === '已完成').length;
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
  const fStatus = document.getElementById('filterStatus').value;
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
    if (fStatus && r.status !== fStatus) return false;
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
      case 'created_asc': return (a.created||'').localeCompare(b.created||'');
      case 'due_asc':
        if (!a.due) return 1; if (!b.due) return -1;
        return a.due.localeCompare(b.due);
      case 'priority': return (priOrder[a.priority] ?? 99) - (priOrder[b.priority] ?? 99);
      default: return (b.created||'').localeCompare(a.created||'');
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
        <td>${buildSelect(options.status, r.status)}</td>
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
      const remark = r.remark || '';
      const remarkHtml = remark.length > 12
        ? `<span class="remark-short">${escapeHtml(remark.slice(0,12))}…</span><span class="remark-full">${escapeHtml(remark)}</span>`
        : escapeHtml(remark);
      tr.innerHTML = `
        <td><input type="checkbox" class="row-check" data-id="${r.id}" ${selectedIds.has(r.id)?'checked':''} /></td>
        <td>${fmt(r.created)}</td>
        <td>${escapeHtml(r.category || '')}</td>
        <td class="title-cell">
          <div>${escapeHtml(r.title)}</div>
          ${renderSubtasksView(r)}
        </td>
        <td><span class="status">${escapeHtml(r.status)}</span></td>
        <td><span class="tag ${priorityClass(r.priority)}">${escapeHtml(r.priority)}</span></td>
        <td>${escapeHtml(r.progress)}</td>
        <td>${fmt(r.due)}</td>
        <td class="remark-cell" data-remark-toggle="1" title="${escapeHtml(remark)}">${remarkHtml}</td>
        <td>
          <div class="row-actions">
            <button data-act="edit" data-id="${r.id}">编辑</button>
            <button data-act="copy" data-id="${r.id}">复制</button>
            ${r.status !== '已完成' ? `<button data-act="done" data-id="${r.id}">完成</button>` : ''}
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

/* ================= 批量操作 ================= */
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

document.getElementById('btnBatchDone').addEventListener('click', async () => {
  if (!selectedIds.size) return;
  if (!confirm(`将选中的 ${selectedIds.size} 条标记为已完成？`)) return;
  const ok = await markDoneRecords([...selectedIds]);
  if (ok) {
    records.forEach(r => { if (selectedIds.has(r.id)) { r.status = '已完成'; r.progress = '已完成'; } });
    selectedIds.clear();
    render();
  }
});

document.getElementById('btnBatchDel').addEventListener('click', async () => {
  if (!selectedIds.size) return;
  if (!confirm(`确定删除选中的 ${selectedIds.size} 条记录？`)) return;
  const ok = await deleteRecords([...selectedIds]);
  if (ok) {
    records = records.filter(r => !selectedIds.has(r.id));
    selectedIds.clear();
    render();
  }
});

document.getElementById('btnBatchClear').addEventListener('click', () => {
  selectedIds.clear();
  tbody.querySelectorAll('input.row-check').forEach(cb => cb.checked = false);
  updateBatchBar();
});

/* ================= 新增/快捷录入 ================= */
document.getElementById('btnAdd').addEventListener('click', () => openModal());
document.getElementById('btnExport').addEventListener('click', exportExcel);
document.getElementById('btnManage').addEventListener('click', openManage);

document.getElementById('btnQuickSave').addEventListener('click', quickSave);
document.getElementById('quickInput').addEventListener('keydown', e => {
  if (e.key === 'Enter') quickSave();
});
async function quickSave() {
  const input = document.getElementById('quickInput');
  const text = input.value.trim();
  if (!text) return;
  const rec = {
    title: text,
    category: firstOf(options.category),
    status: firstOf(options.status) || '待办',
    priority: options.priority.includes('一般') ? '一般' : firstOf(options.priority),
    progress: firstOf(options.progress) || '未开始',
    due: '',
    remark: '',
    subtasks: [],
    created: todayStr(),
  };
  const saved = await insertRecord(rec);
  if (saved) {
    records.unshift(saved);
    input.value = '';
    renderCalendar(); render();
  }
}

/* ================= 表格内点击事件 ================= */
tbody.addEventListener('click', async e => {
  const remarkCell = e.target.closest('[data-remark-toggle]');
  if (remarkCell) { remarkCell.classList.toggle('expanded'); return; }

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
      if (st) { st.done = cb.checked; await updateRecord(rec); }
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
  else if (act === 'done') {
    rec.status = '已完成'; rec.progress = '已完成';
    const ok = await updateRecord(rec);
    if (ok) render();
  }
  else if (act === 'copy') {
    const newRec = {
      title: rec.title,
      category: rec.category,
      status: firstOf(options.status) || '待办',
      priority: rec.priority,
      progress: firstOf(options.progress) || '未开始',
      due: '',
      remark: rec.remark || '',
      subtasks: (rec.subtasks||[]).map(s => ({ id: uid(), text: s.text, done: false })),
      created: todayStr(),
    };
    const saved = await insertRecord(newRec);
    if (saved) { records.unshift(saved); render(); }
  }
  else if (act === 'del') {
    if (confirm('确定删除这条工作记录吗？')) {
      const ok = await deleteRecord(id);
      if (ok) {
        records = records.filter(r => r.id !== id);
        selectedIds.delete(id);
        render();
      }
    }
  }
});

async function saveInline(id) {
  const tr = tbody.querySelector('tr.editing');
  if (!tr) return;
  const rec = records.find(r => r.id === id);
  if (!rec) return;

  const selects = tr.querySelectorAll('select.inline-input');
  const category = selects[0]?.value;
  const status = selects[1]?.value;
  const priority = selects[2]?.value;
  const progress = selects[3]?.value;

  const titleEl = tr.querySelector('[data-field="title"]');
  const dueEl = tr.querySelector('[data-field="due"]');
  const remarkEl = tr.querySelector('[data-field="remark"]');
  if (!titleEl.value.trim()) { alert('工作内容不能为空'); titleEl.focus(); return; }

  rec.title = titleEl.value.trim();
  rec.category = category;
  rec.status = status;
  rec.priority = priority;
  rec.progress = progress;
  rec.due = dueEl.value;
  rec.remark = remarkEl.value.trim();

  const newSubs = [];
  tr.querySelectorAll('[data-strow]').forEach(row => {
    const textEl = row.querySelector('.st-text');
    const doneEl = row.querySelector('.st-done');
    const stid = row.dataset.strow;
    const text = textEl.value.trim();
    if (text) newSubs.push({ id: stid, text, done: doneEl.checked });
  });
  rec.subtasks = newSubs;

  const ok = await updateRecord(rec);
  if (ok) {
    editingId = null;
    render();
  }
}

['searchInput','filterStatus','filterPriority','filterCategory','sortBy'].forEach(id => {
  document.getElementById(id).addEventListener('input', () => {
    persistFilters();
    render();
  });
});

/* ================= 新增弹窗 ================= */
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
  fillSelect(document.getElementById('fStatus'), options.status, firstOf(options.status) || '待办');
  fillSelect(document.getElementById('fPriority'), options.priority, options.priority.includes('一般') ? '一般' : firstOf(options.priority));
  fillSelect(document.getElementById('fProgress'), options.progress, firstOf(options.progress) || '未开始');

  modalMask.style.display = 'flex';
  document.getElementById('fTitle').focus();
}
function closeModal() { modalMask.style.display = 'none'; }

document.getElementById('btnCancel').addEventListener('click', closeModal);
modalMask.addEventListener('click', e => { if (e.target === modalMask) closeModal(); });

workForm.addEventListener('submit', async e => {
  e.preventDefault();
  const data = {
    title: document.getElementById('fTitle').value.trim(),
    category: document.getElementById('fCategory').value,
    status: document.getElementById('fStatus').value,
    priority: document.getElementById('fPriority').value,
    progress: document.getElementById('fProgress').value,
    due: document.getElementById('fDue').value,
    remark: document.getElementById('fRemark').value.trim(),
    subtasks: [],
    created: todayStr(),
  };
  if (!data.title) return;

  const saved = await insertRecord(data);
  if (saved) {
    records.unshift(saved);
    closeModal();
    renderCalendar(); render();
  }
});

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
  document.querySelectorAll('.mtab').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.tab === manageTab);
  });
}
document.getElementById('manageTabs').addEventListener('click', e => {
  const btn = e.target.closest('.mtab');
  if (!btn) return;
  manageTab = btn.dataset.tab;
  renderManageTabs();
  renderManageList();
});

function renderManageList() {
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

/* ================= 导出 ================= */
function exportExcel() {
  if (!records.length) { alert('暂无数据可导出'); return; }
  const rows = records.map(r => ({
    '录入时间': fmt(r.created),
    '工作类型': r.category || '',
    '工作内容': r.title,
    '状态': r.status,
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