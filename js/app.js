import * as db from './db.js';
import { getRateToHKD, calcHKD } from './fx.js';
import * as gsheet from './gsheet.js';
import { processDueRecurring } from './recurring.js';
import { renderReports, formatHKD, formatRecordAmount } from './reports.js';

const state = {
  transactions: [],
  categories: [],
  recurring: [],
  txType: 'expense',
  fromAccount: '私人',
  toAccount: '私人',
  selectedCategory: '',
  selectedSubcategory: '',
  historyAccount: 'ALL',
  historyRange: 'today',
  historyLimit: 60,
  reportAccount: '私人',
  reportPeriodType: 'month',
  reportTxType: 'expense',
  trendCat: 'ALL',
  trendSub: 'ALL',
  webAppUrl: '',
  secretToken: ''
};

function showToast(msg, ms = 3200) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => el.classList.add('hidden'), ms);
}

function todayISO() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function currentMonthISO() {
  return todayISO().slice(0, 7);
}

function isoToYYYYMMDD(iso) {
  return (iso || '').replaceAll('-', '');
}

function yyyymmddToISO(str) {
  if (!str || str.length !== 8) return todayISO();
  return `${str.slice(0, 4)}-${str.slice(4, 6)}-${str.slice(6, 8)}`;
}

function sortTransactionsDesc(list) {
  return list.sort((a, b) => (b.date || '').localeCompare(a.date || '') || String(b.id).localeCompare(String(a.id)));
}

async function init() {
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }

  document.getElementById('tx-date').value = todayISO();
  document.getElementById('history-date').value = todayISO();
  document.getElementById('history-month').value = currentMonthISO();
  document.getElementById('report-month-num').value = currentMonthISO().slice(5, 7);
  document.getElementById('rec-start').value = todayISO();

  state.webAppUrl = (await db.getSetting('webAppUrl', '')) || '';
  state.secretToken = (await db.getSetting('secretToken', '')) || '';
  gsheet.configureBridge(state.webAppUrl, state.secretToken);
  document.getElementById('cfg-webapp-url').value = state.webAppUrl;
  document.getElementById('cfg-token').value = state.secretToken;

  await loadLocalData();
  if (state.transactions.length === 0 && state.categories.length === 0) {
    await loadSeedData(true);
  }

  await runRecurringCheck();
  populateYearSelect();
  renderAll();
  bindEvents();

  if (gsheet.isConfigured()) {
    pullFromSheet(true);
  }
}

async function loadLocalData() {
  const [txs, cats, recs] = await Promise.all([
    db.getAll('transactions'),
    db.getAll('categories'),
    db.getAll('recurring')
  ]);
  state.transactions = sortTransactionsDesc(txs);
  state.categories = cats.sort((a, b) => a.name.localeCompare(b.name));
  state.recurring = recs;
}

async function loadSeedData(silent = false) {
  try {
    const res = await fetch('./data/seed_2016plus.json');
    if (!res.ok) {
      if (!silent) showToast('請先至「設定」貼上 Apps Script 網址與密碼並從 Google Sheet 同步');
      return;
    }
    const seed = await res.json();
    await db.replaceAll('transactions', seed.transactions || []);
    await db.replaceAll('categories', seed.categories || []);
    const seededRecs = (seed.recurring || []).map((r) => ({
      ...r,
      frequency: 'monthly',
      endType: r.deadline ? 'deadline' : 'never',
      maxCount: 0,
      executedCount: 0,
      lastRunDate: r.lastDate || '',
      active: false
    }));
    await db.replaceAll('recurring', seededRecs);
    await loadLocalData();
    if (!silent) showToast(`已載入 ${state.transactions.length} 筆 2016+ 紀錄`);
  } catch (err) {
    if (!silent) showToast(`載入失敗：${err.message}`);
  }
}

async function runRecurringCheck() {
  if (state.recurring.length === 0) return;
  const { generated, updatedRules } = await processDueRecurring(state.recurring);
  if (generated.length === 0) return;

  for (const tx of generated) {
    await db.putOne('transactions', tx);
    state.transactions.unshift(tx);
    if (gsheet.isConfigured()) {
      gsheet.appendTransactionToSheet(tx).catch(() => {});
    }
  }
  state.transactions = sortTransactionsDesc(state.transactions);
  state.recurring = updatedRules;
  await db.replaceAll('recurring', updatedRules);
  if (gsheet.isConfigured()) {
    gsheet.syncRecurringToSheet(updatedRules).catch(() => {});
  }
  showToast(`已自動補登 ${generated.length} 筆重複項目`);
}

function populateYearSelect() {
  const yearSel = document.getElementById('report-year');
  const years = new Set();
  for (const tx of state.transactions) {
    if (tx.date && tx.date.length >= 4) years.add(tx.date.slice(0, 4));
  }
  const currentYear = String(new Date().getFullYear());
  years.add(currentYear);
  yearSel.innerHTML = '';
  for (const y of [...years].sort().reverse()) {
    const opt = document.createElement('option');
    opt.value = y;
    opt.textContent = `${y} 年`;
    yearSel.appendChild(opt);
  }
  yearSel.value = currentYear;
}

function renderAll() {
  renderCategoryPickers();
  renderHistoryFilterOptions();
  renderHistoryList();
  renderCategoryManager();
  renderRecurringManager();
  updateSyncStatusText();
}

function updateSyncStatusText() {
  // Status subtitle removed per user preference
}

/* ---------- TAB 1: 記帳 ---------- */
function renderCategoryPickers() {
  const matching = state.categories.filter((c) => c.type === state.txType);
  if (!matching.some((c) => c.name === state.selectedCategory)) {
    state.selectedCategory = matching[0]?.name || '';
  }

  const catGrid = document.getElementById('tx-category-grid');
  catGrid.innerHTML = '';
  for (const cat of matching) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `chip-btn ${cat.name === state.selectedCategory ? 'active' : ''}`;
    btn.textContent = cat.name;
    btn.addEventListener('click', () => {
      state.selectedCategory = cat.name;
      state.selectedSubcategory = '';
      renderCategoryPickers();
    });
    catGrid.appendChild(btn);
  }

  const activeCat = matching.find((c) => c.name === state.selectedCategory);
  const subs = activeCat?.subcategories || [];
  if (state.selectedSubcategory && !subs.includes(state.selectedSubcategory)) {
    state.selectedSubcategory = '';
  }

  const subGrid = document.getElementById('tx-subcategory-grid');
  subGrid.innerHTML = '';
  const noneBtn = document.createElement('button');
  noneBtn.type = 'button';
  noneBtn.className = `chip-btn ${state.selectedSubcategory === '' ? 'active' : ''}`;
  noneBtn.textContent = '（不選）';
  noneBtn.addEventListener('click', () => {
    state.selectedSubcategory = '';
    renderCategoryPickers();
  });
  subGrid.appendChild(noneBtn);

  for (const sub of subs) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `chip-btn ${sub === state.selectedSubcategory ? 'active' : ''}`;
    btn.textContent = sub;
    btn.addEventListener('click', () => {
      state.selectedSubcategory = state.selectedSubcategory === sub ? '' : sub;
      renderCategoryPickers();
    });
    subGrid.appendChild(btn);
  }
}

async function updateFxPreview() {
  const curr = document.getElementById('tx-currency').value;
  const amount = parseFloat(document.getElementById('tx-amount').value || '0') || 0;
  const fxRow = document.getElementById('fx-row');
  if (curr === 'HKD') {
    fxRow.classList.add('hidden');
    return;
  }
  fxRow.classList.remove('hidden');
  document.getElementById('fx-curr-label').textContent = curr;

  const rateInput = document.getElementById('tx-rate');
  if (!rateInput.dataset.manualFor || rateInput.dataset.manualFor !== curr) {
    const rate = await getRateToHKD(curr);
    rateInput.value = rate;
    rateInput.dataset.manualFor = curr;
  }
  const rate = parseFloat(rateInput.value || '1') || 1;
  document.getElementById('fx-hkd-value').textContent = '$' + formatRecordAmount(calcHKD(amount, rate));
}

function createTxItemElement(tx) {
  const div = document.createElement('div');
  div.className = 'tx-item';
  const accText = tx.fromAccount || tx.toAccount || '';
  const titleText = `${tx.category}${tx.subcategory ? ' · ' + tx.subcategory : ''}`;
  const sign = tx.type === 'expense' ? '-' : tx.type === 'income' ? '+' : '⇄';
  const showHkdSub = tx.currency && tx.currency !== 'HKD';

  div.innerHTML = `
    <div class="tx-left">
      <div class="tx-cat">${titleText}</div>
      <div class="tx-meta">${yyyymmddToISO(tx.date)} · ${accText}${tx.note ? ' · ' + tx.note : ''}</div>
    </div>
    <div class="tx-right">
      <div class="tx-amount ${tx.type}">${sign}${tx.currency} ${formatRecordAmount(tx.amount)}</div>
      ${showHkdSub ? `<div class="tx-hkd-sub">≈ $${formatRecordAmount(tx.hkdAmount)}</div>` : ''}
    </div>
  `;
  div.addEventListener('click', () => openEditModal(tx));
  return div;
}

async function handleSaveTransaction() {
  const amount = parseFloat(document.getElementById('tx-amount').value || '0');
  if (!amount || amount <= 0) {
    showToast('請輸入大於 0 的金額');
    return;
  }

  const currency = document.getElementById('tx-currency').value;
  const rate = currency === 'HKD' ? 1 : (parseFloat(document.getElementById('tx-rate').value || '1') || 1);
  const hkdAmount = calcHKD(amount, rate);
  const dateISO = document.getElementById('tx-date').value || todayISO();
  const dateStr = isoToYYYYMMDD(dateISO);
  const note = document.getElementById('tx-note').value.trim();
  const isRecurring = document.getElementById('tx-is-recurring').checked;

  let periodicId = '';
  if (isRecurring) {
    periodicId = `rec_${Date.now()}`;
    const endType = document.getElementById('tx-rec-end-type').value;
    const rule = {
      id: periodicId,
      type: state.txType,
      currency,
      amount,
      category: state.selectedCategory,
      subcategory: state.selectedSubcategory,
      fromAccount: state.txType === 'expense' ? state.fromAccount : '',
      toAccount: state.txType === 'income' ? state.toAccount : '',
      note,
      frequency: document.getElementById('tx-rec-freq').value,
      startDate: dateStr,
      endType,
      maxCount: endType === 'count' ? (parseInt(document.getElementById('tx-rec-max-count').value || '1', 10) || 1) : 0,
      executedCount: 1,
      deadline: endType === 'deadline' ? isoToYYYYMMDD(document.getElementById('tx-rec-deadline').value) : '',
      lastRunDate: dateStr,
      active: true
    };
    await db.putOne('recurring', rule);
    state.recurring.push(rule);
    renderRecurringManager();
    if (gsheet.isConfigured()) {
      gsheet.syncRecurringToSheet(state.recurring).catch(() => {});
    }
  }

  const tx = {
    id: String(Date.now()),
    uid: `pwa_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    type: state.txType,
    currency,
    amount,
    rate,
    hkdAmount,
    category: state.selectedCategory,
    subcategory: state.selectedSubcategory,
    date: dateStr,
    fromAccount: state.txType === 'income' ? '' : state.fromAccount,
    toAccount: state.txType === 'expense' ? '' : state.toAccount,
    note,
    periodic: periodicId,
    time: '',
    status: ''
  };

  await db.putOne('transactions', tx);
  state.transactions.unshift(tx);
  state.transactions = sortTransactionsDesc(state.transactions);

  document.getElementById('tx-amount').value = '';
  document.getElementById('tx-note').value = '';
  document.getElementById('tx-is-recurring').checked = false;
  document.getElementById('tx-recurring-options').classList.add('hidden');
  updateFxPreview();
  renderHistoryList();
  updateSyncStatusText();

  if (gsheet.isConfigured()) {
    try {
      await gsheet.appendTransactionToSheet(tx);
      showToast(isRecurring ? '已儲存重複記帳並同步至 Google Sheet' : '已儲存並同步至 Google Sheet');
    } catch (err) {
      showToast(`已存本機，背景同步失敗：${err.message}`);
    }
  } else {
    showToast(isRecurring ? '已儲存記帳並建立重複規則' : '已儲存至本機');
  }
}

/* ---------- TAB 2: 明細 ---------- */
function renderHistoryFilterOptions() {
  const sel = document.getElementById('history-category');
  const current = sel.value || 'ALL';
  sel.innerHTML = '<option value="ALL">全部分類</option>';
  for (const cat of state.categories) {
    const opt = document.createElement('option');
    opt.value = cat.name;
    opt.textContent = cat.name;
    sel.appendChild(opt);
  }
  sel.value = current;
}

function getFilteredHistory() {
  const dateVal = isoToYYYYMMDD(document.getElementById('history-date').value);
  const monthVal = (document.getElementById('history-month').value || '').replace('-', '');
  const catVal = document.getElementById('history-category').value;
  const q = document.getElementById('history-search').value.trim().toLowerCase();

  return state.transactions.filter((tx) => {
    if (state.historyAccount !== 'ALL') {
      if (tx.fromAccount !== state.historyAccount && tx.toAccount !== state.historyAccount) return false;
    }
    if (state.historyRange === 'today' && dateVal && tx.date !== dateVal) return false;
    if (state.historyRange === 'month' && monthVal && !(tx.date || '').startsWith(monthVal)) return false;
    if (catVal !== 'ALL' && tx.category !== catVal) return false;
    if (q) {
      const hay = `${tx.category} ${tx.subcategory} ${tx.note} ${tx.amount}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

function renderHistoryList() {
  const filtered = getFilteredHistory();
  let inc = 0;
  let exp = 0;
  for (const tx of filtered) {
    const h = Number(tx.hkdAmount) || 0;
    if (tx.type === 'income') inc += h;
    else if (tx.type === 'expense') exp += h;
  }

  document.getElementById('history-summary-bar').innerHTML =
    `<span>共 ${filtered.length} 筆</span><span>收入 ${formatHKD(inc)} · 支出 ${formatHKD(exp)}</span>`;

  const listEl = document.getElementById('history-list');
  listEl.innerHTML = '';
  if (filtered.length === 0) {
    listEl.innerHTML = '<div class="card"><p class="muted-text" style="margin:0;text-align:center;">此篩選條件下暫無收支紀錄</p></div>';
  } else {
    const slice = filtered.slice(0, state.historyLimit);
    for (const tx of slice) {
      listEl.appendChild(createTxItemElement(tx));
    }
  }

  const moreBtn = document.getElementById('btn-load-more');
  if (filtered.length > state.historyLimit) moreBtn.classList.remove('hidden');
  else moreBtn.classList.add('hidden');
}

/* ---------- Edit Transaction Modal ---------- */
function openEditModal(tx) {
  document.getElementById('edit-tx-id').value = tx.id;
  document.getElementById('edit-tx-currency').value = tx.currency || 'HKD';
  document.getElementById('edit-tx-amount').value = tx.amount;
  document.getElementById('edit-tx-rate').value = tx.rate || 1;
  document.getElementById('edit-tx-date').value = yyyymmddToISO(tx.date);
  document.getElementById('edit-tx-from').value = tx.fromAccount || '';
  document.getElementById('edit-tx-to').value = tx.toAccount || '';
  document.getElementById('edit-tx-note').value = tx.note || '';

  const catSel = document.getElementById('edit-tx-category');
  catSel.innerHTML = '';
  for (const c of state.categories) {
    const opt = document.createElement('option');
    opt.value = c.name;
    opt.textContent = c.name;
    catSel.appendChild(opt);
  }
  catSel.value = tx.category;
  populateEditSubcategories(tx.category, tx.subcategory);

  document.getElementById('modal-edit-tx').classList.remove('hidden');
}

function populateEditSubcategories(catName, selectedSub = '') {
  const subSel = document.getElementById('edit-tx-subcategory');
  const cat = state.categories.find((c) => c.name === catName);
  subSel.innerHTML = '<option value="">（無）</option>';
  for (const s of cat?.subcategories || []) {
    const opt = document.createElement('option');
    opt.value = s;
    opt.textContent = s;
    subSel.appendChild(opt);
  }
  subSel.value = selectedSub || '';
}

/* ---------- TAB 4: Categories (with Rename) & Recurring ---------- */
function renderCategoryManager() {
  const container = document.getElementById('category-manager-list');
  container.innerHTML = '';
  for (const cat of state.categories) {
    const item = document.createElement('div');
    item.className = 'settings-item';

    const head = document.createElement('div');
    head.className = 'settings-item-head';
    head.innerHTML = `
      <div>
        <strong>${cat.name}</strong>
        <small class="muted-text">(${cat.type === 'income' ? '收入' : '支出'})</small>
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        <button type="button" class="link-btn btn-rename-cat">改名</button>
        <button type="button" class="link-btn btn-add-sub">+ 子分類</button>
        <button type="button" class="link-btn btn-del-cat" style="color:#e11d48;">刪除</button>
      </div>
    `;

    head.querySelector('.btn-rename-cat').addEventListener('click', async () => {
      const next = prompt(`修改分類名稱「${cat.name}」為：`, cat.name);
      if (!next || !next.trim() || next.trim() === cat.name) return;
      const newName = next.trim();
      if (state.categories.some((c) => c.name === newName)) {
        return showToast('已存在相同名稱的分類');
      }
      const oldName = cat.name;
      await db.deleteOne('categories', oldName);
      cat.name = newName;
      await db.putOne('categories', cat);

      for (const tx of state.transactions) {
        if (tx.category === oldName) {
          tx.category = newName;
          await db.putOne('transactions', tx);
        }
      }
      state.categories.sort((a, b) => a.name.localeCompare(b.name));
      renderAll();
      if (gsheet.isConfigured()) {
        gsheet.renameCategoryInSheet(oldName, newName, state.categories)
          .then(() => showToast(`已改名為「${newName}」並同步至 Google Sheet`))
          .catch((err) => showToast(`已改名，同步失敗：${err.message}`));
      } else {
        showToast(`已將分類改名為「${newName}」`);
      }
    });

    head.querySelector('.btn-add-sub').addEventListener('click', async () => {
      const subName = prompt(`在「${cat.name}」新增子分類：`);
      if (!subName || !subName.trim()) return;
      const clean = subName.trim();
      if (!cat.subcategories.includes(clean)) {
        cat.subcategories.push(clean);
        await db.putOne('categories', cat);
        syncCategoriesIfConnected();
        renderAll();
      }
    });

    head.querySelector('.btn-del-cat').addEventListener('click', async () => {
      if (!confirm(`確定刪除分類「${cat.name}」？（不會刪除歷史交易紀錄）`)) return;
      await db.deleteOne('categories', cat.name);
      state.categories = state.categories.filter((c) => c.name !== cat.name);
      syncCategoriesIfConnected();
      renderAll();
    });

    const subList = document.createElement('div');
    subList.className = 'sub-chip-list';
    for (const sub of cat.subcategories) {
      const chip = document.createElement('span');
      chip.className = 'sub-chip';
      chip.innerHTML = `${sub} <button type="button" class="sub-chip-edit" aria-label="改名">✎</button> <button type="button" class="sub-chip-del" aria-label="刪除子分類">✕</button>`;

      chip.querySelector('.sub-chip-edit').addEventListener('click', async () => {
        const next = prompt(`修改子分類「${sub}」為：`, sub);
        if (!next || !next.trim() || next.trim() === sub) return;
        const newSub = next.trim();
        const oldSub = sub;
        cat.subcategories = cat.subcategories.map((s) => (s === oldSub ? newSub : s));
        await db.putOne('categories', cat);
        for (const tx of state.transactions) {
          if (tx.category === cat.name && tx.subcategory === oldSub) {
            tx.subcategory = newSub;
            await db.putOne('transactions', tx);
          }
        }
        renderAll();
        if (gsheet.isConfigured()) {
          gsheet.renameSubcategoryInSheet(cat.name, oldSub, newSub, state.categories)
            .then(() => showToast(`子分類已改為「${newSub}」並同步`))
            .catch((err) => showToast(`已改名，同步失敗：${err.message}`));
        } else {
          showToast(`子分類已改為「${newSub}」`);
        }
      });

      chip.querySelector('.sub-chip-del').addEventListener('click', async () => {
        cat.subcategories = cat.subcategories.filter((s) => s !== sub);
        await db.putOne('categories', cat);
        syncCategoriesIfConnected();
        renderAll();
      });
      subList.appendChild(chip);
    }

    item.appendChild(head);
    item.appendChild(subList);
    container.appendChild(item);
  }
}

function syncCategoriesIfConnected() {
  if (gsheet.isConfigured()) {
    gsheet.syncCategoriesToSheet(state.categories).catch(() => {});
  }
}

function syncRecurringIfConnected() {
  if (gsheet.isConfigured()) {
    gsheet.syncRecurringToSheet(state.recurring).catch(() => {});
  }
}

function renderRecurringManager() {
  const container = document.getElementById('recurring-list');
  container.innerHTML = '';
  if (state.recurring.length === 0) {
    container.innerHTML = '<p class="muted-text">尚無重複項目</p>';
    return;
  }

  for (const r of state.recurring) {
    const item = document.createElement('div');
    item.className = 'settings-item';
    const acc = r.type === 'income' ? r.toAccount : r.fromAccount;
    const freqMap = { daily: '每日', weekly: '每週', monthly: '每月', yearly: '每年' };
    const endLabel = r.endType === 'count'
      ? `限 ${r.maxCount} 次 (已執行 ${r.executedCount || 0} 次)`
      : r.endType === 'deadline'
        ? `截止 ${yyyymmddToISO(r.deadline)}`
        : '無限期';

    item.innerHTML = `
      <div class="settings-item-head">
        <div>
          <strong>${r.category}${r.subcategory ? ' · ' + r.subcategory : ''}</strong>
          <small class="muted-text">(${r.active === false ? '已暫停' : '啟用中'})</small>
          <div class="tx-meta">${acc} · ${r.currency} ${formatRecordAmount(r.amount)} · ${freqMap[r.frequency] || '每月'} · ${endLabel}</div>
          ${r.note ? `<div class="tx-meta">${r.note}</div>` : ''}
        </div>
        <div style="display:flex;gap:8px;flex-shrink:0;">
          <button type="button" class="link-btn btn-toggle-rec">${r.active === false ? '啟用' : '暫停'}</button>
          <button type="button" class="link-btn btn-del-rec" style="color:#e11d48;">刪除</button>
        </div>
      </div>
    `;

    item.querySelector('.btn-toggle-rec').addEventListener('click', async () => {
      r.active = r.active === false;
      await db.putOne('recurring', r);
      syncRecurringIfConnected();
      renderRecurringManager();
    });

    item.querySelector('.btn-del-rec').addEventListener('click', async () => {
      if (!confirm('確定刪除此重複規則？')) return;
      await db.deleteOne('recurring', r.id);
      state.recurring = state.recurring.filter((x) => x.id !== r.id);
      syncRecurringIfConnected();
      renderRecurringManager();
    });

    container.appendChild(item);
  }
}

function populateRecurringCategorySelects() {
  const type = document.getElementById('rec-type').value;
  const catSel = document.getElementById('rec-category');
  const matching = state.categories.filter((c) => c.type === type);
  catSel.innerHTML = '';
  for (const c of matching) {
    const opt = document.createElement('option');
    opt.value = c.name;
    opt.textContent = c.name;
    catSel.appendChild(opt);
  }
  populateRecurringSubcategories();
}

function populateRecurringSubcategories() {
  const catName = document.getElementById('rec-category').value;
  const cat = state.categories.find((c) => c.name === catName);
  const subSel = document.getElementById('rec-subcategory');
  subSel.innerHTML = '<option value="">（無）</option>';
  for (const s of cat?.subcategories || []) {
    const opt = document.createElement('option');
    opt.value = s;
    opt.textContent = s;
    subSel.appendChild(opt);
  }
}

/* ---------- Navigation & Reports ---------- */
function switchTab(tabName) {
  document.querySelectorAll('.view').forEach((v) => v.classList.remove('active'));
  document.getElementById(`view-${tabName}`).classList.add('active');
  document.querySelectorAll('.nav-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.tab === tabName);
  });
  const titles = { add: '記帳', history: '明細', reports: '報表', settings: '設定' };
  document.getElementById('header-title').textContent = titles[tabName] || '記帳';

  if (tabName === 'reports') {
    refreshReports();
  } else if (tabName === 'history') {
    renderHistoryList();
  }
}

function refreshReports() {
  renderReports(
    state.transactions,
    {
      accountFilter: state.reportAccount,
      periodType: state.reportPeriodType,
      yearVal: document.getElementById('report-year').value || String(new Date().getFullYear()),
      monthNumVal: document.getElementById('report-month-num').value || currentMonthISO().slice(5, 7),
      reportTxType: state.reportTxType,
      trendCat: state.trendCat,
      trendSub: state.trendSub
    },
    (cat, sub) => {
      state.trendCat = cat;
      state.trendSub = sub;
      refreshReports();
    }
  );
}

async function pullFromSheet(silent = false) {
  if (!gsheet.isConfigured()) {
    if (!silent) showToast('請先在「設定」填入 Apps Script 網址與密碼');
    return;
  }
  if (!silent) showToast('正在從 Google Sheet 同步...');
  try {
    const data = await gsheet.pullAllFromSheet();
    const remoteTxs = data.transactions || [];
    if (remoteTxs.length > 0) {
      await db.replaceAll('transactions', remoteTxs);
    } else if (state.transactions.length > 0 && !silent) {
      showToast('Google Sheet 目前尚無交易紀錄，保留本機資料（請點「上傳至 Google Sheet」）', 4500);
      return;
    }
    if (data.categories?.length > 0) await db.replaceAll('categories', data.categories);
    if (data.recurring?.length > 0) await db.replaceAll('recurring', data.recurring);
    await loadLocalData();
    populateYearSelect();
    renderAll();
    if (!silent) showToast(`同步完成：共 ${state.transactions.length} 筆紀錄`);
  } catch (err) {
    if (!silent) showToast(`同步失敗：${err.message}`);
  }
}

function bindEvents() {
  document.querySelectorAll('.nav-btn').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  // Type segmented control (支出 / 收入)
  document.querySelectorAll('#tx-type-tabs .seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('#tx-type-tabs .seg-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      state.txType = btn.dataset.type;

      const fromGroup = document.getElementById('account-from-group');
      const toGroup = document.getElementById('account-to-group');
      if (state.txType === 'expense') {
        fromGroup.classList.remove('hidden');
        toGroup.classList.add('hidden');
      } else {
        fromGroup.classList.add('hidden');
        toGroup.classList.remove('hidden');
      }
      renderCategoryPickers();
    });
  });

  // Account pills
  document.querySelectorAll('#tx-from-account-pills .pill-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('#tx-from-account-pills .pill-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      state.fromAccount = btn.dataset.account;
    });
  });
  document.querySelectorAll('#tx-to-account-pills .pill-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('#tx-to-account-pills .pill-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      state.toAccount = btn.dataset.account;
    });
  });

  // Inline recurring toggle on 記帳 form
  document.getElementById('tx-is-recurring').addEventListener('change', (e) => {
    document.getElementById('tx-recurring-options').classList.toggle('hidden', !e.target.checked);
  });
  document.getElementById('tx-rec-end-type').addEventListener('change', (e) => {
    document.getElementById('tx-rec-count-group').classList.toggle('hidden', e.target.value !== 'count');
    document.getElementById('tx-rec-deadline-group').classList.toggle('hidden', e.target.value !== 'deadline');
  });

  // Currency & amount FX preview
  document.getElementById('tx-currency').addEventListener('change', () => {
    delete document.getElementById('tx-rate').dataset.manualFor;
    updateFxPreview();
  });
  document.getElementById('tx-amount').addEventListener('input', updateFxPreview);
  document.getElementById('tx-rate').addEventListener('input', updateFxPreview);

  document.getElementById('btn-save-tx').addEventListener('click', handleSaveTransaction);
  document.getElementById('btn-quick-manage-cat').addEventListener('click', () => switchTab('settings'));

  // History filters (default: 今天)
  document.querySelectorAll('#history-account-filter .pill-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('#history-account-filter .pill-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      state.historyAccount = btn.dataset.account;
      state.historyLimit = 60;
      renderHistoryList();
    });
  });
  document.querySelectorAll('#history-range-pills .pill-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('#history-range-pills .pill-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      state.historyRange = btn.dataset.range;
      document.getElementById('history-date').classList.toggle('hidden', state.historyRange !== 'today');
      document.getElementById('history-month').classList.toggle('hidden', state.historyRange !== 'month');
      state.historyLimit = 60;
      renderHistoryList();
    });
  });
  ['history-date', 'history-month', 'history-category', 'history-search'].forEach((id) => {
    document.getElementById(id).addEventListener('input', () => {
      state.historyLimit = 60;
      renderHistoryList();
    });
  });
  document.getElementById('btn-load-more').addEventListener('click', () => {
    state.historyLimit += 80;
    renderHistoryList();
  });

  // Edit Transaction Modal
  document.getElementById('edit-tx-category').addEventListener('change', (e) => {
    populateEditSubcategories(e.target.value);
  });
  document.getElementById('btn-update-tx').addEventListener('click', async () => {
    const id = document.getElementById('edit-tx-id').value;
    const tx = state.transactions.find((t) => String(t.id) === String(id));
    if (!tx) return;
    tx.currency = document.getElementById('edit-tx-currency').value;
    tx.amount = parseFloat(document.getElementById('edit-tx-amount').value || '0') || 0;
    tx.rate = parseFloat(document.getElementById('edit-tx-rate').value || '1') || 1;
    tx.hkdAmount = calcHKD(tx.amount, tx.rate);
    tx.date = isoToYYYYMMDD(document.getElementById('edit-tx-date').value);
    tx.category = document.getElementById('edit-tx-category').value;
    tx.subcategory = document.getElementById('edit-tx-subcategory').value;
    tx.fromAccount = document.getElementById('edit-tx-from').value;
    tx.toAccount = document.getElementById('edit-tx-to').value;
    tx.note = document.getElementById('edit-tx-note').value.trim();
    tx.type = tx.toAccount && !tx.fromAccount ? 'income' : 'expense';

    await db.putOne('transactions', tx);
    state.transactions = sortTransactionsDesc(state.transactions);
    document.getElementById('modal-edit-tx').classList.add('hidden');
    renderAll();
    if (gsheet.isConfigured()) {
      gsheet.updateTransactionInSheet(tx).catch(() => {});
    }
    showToast('已更新紀錄');
  });
  document.getElementById('btn-delete-tx').addEventListener('click', async () => {
    const id = document.getElementById('edit-tx-id').value;
    if (!confirm('確定刪除此筆紀錄？')) return;
    await db.deleteOne('transactions', id);
    state.transactions = state.transactions.filter((t) => String(t.id) !== String(id));
    document.getElementById('modal-edit-tx').classList.add('hidden');
    renderAll();
    if (gsheet.isConfigured()) {
      gsheet.deleteTransactionInSheet(id).catch(() => {});
    }
    showToast('已刪除紀錄');
  });

  // Reports filters
  document.querySelectorAll('#report-account-filter .pill-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('#report-account-filter .pill-btn').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      state.reportAccount = btn.dataset.account;
      refreshReports();
    });
  });
  document.getElementById('report-period-type').addEventListener('change', (e) => {
    state.reportPeriodType = e.target.value;
    document.getElementById('report-year').classList.toggle('hidden', state.reportPeriodType === 'all');
    document.getElementById('report-month-num').classList.toggle('hidden', state.reportPeriodType !== 'month');
    refreshReports();
  });
  document.getElementById('report-month-num').addEventListener('change', refreshReports);
  document.getElementById('report-year').addEventListener('change', refreshReports);
  document.getElementById('btn-toggle-report-type').addEventListener('click', (e) => {
    state.reportTxType = state.reportTxType === 'expense' ? 'income' : 'expense';
    e.target.textContent = state.reportTxType === 'expense' ? '切換看收入' : '切換看支出';
    document.getElementById('subcategory-drilldown-card').classList.add('hidden');
    refreshReports();
  });
  document.getElementById('btn-close-drilldown').addEventListener('click', () => {
    document.getElementById('subcategory-drilldown-card').classList.add('hidden');
  });
  document.getElementById('btn-reset-trend').addEventListener('click', () => {
    state.trendCat = 'ALL';
    state.trendSub = 'ALL';
    refreshReports();
  });

  // Category Modal
  document.getElementById('btn-add-category').addEventListener('click', () => {
    document.getElementById('cat-new-name').value = '';
    document.getElementById('cat-new-subs').value = '';
    document.getElementById('modal-category').classList.remove('hidden');
  });
  document.getElementById('btn-save-new-cat').addEventListener('click', async () => {
    const type = document.getElementById('cat-new-type').value;
    const name = document.getElementById('cat-new-name').value.trim();
    const subs = document.getElementById('cat-new-subs').value
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (!name) return showToast('請輸入分類名稱');
    const cat = { name, type, subcategories: subs };
    await db.putOne('categories', cat);
    state.categories = [...state.categories.filter((c) => c.name !== name), cat].sort((a, b) => a.name.localeCompare(b.name));
    document.getElementById('modal-category').classList.add('hidden');
    syncCategoriesIfConnected();
    renderAll();
    showToast(`已新增分類「${name}」`);
  });

  // Recurring Modal
  document.getElementById('btn-add-recurring').addEventListener('click', () => {
    populateRecurringCategorySelects();
    document.getElementById('modal-recurring').classList.remove('hidden');
  });
  document.getElementById('rec-type').addEventListener('change', populateRecurringCategorySelects);
  document.getElementById('rec-category').addEventListener('change', populateRecurringSubcategories);
  document.getElementById('rec-end-type').addEventListener('change', (e) => {
    document.getElementById('rec-count-group').classList.toggle('hidden', e.target.value !== 'count');
    document.getElementById('rec-deadline-group').classList.toggle('hidden', e.target.value !== 'deadline');
  });
  document.getElementById('btn-save-recurring').addEventListener('click', async () => {
    const type = document.getElementById('rec-type').value;
    const account = document.getElementById('rec-account').value;
    const currency = document.getElementById('rec-currency').value;
    const amount = parseFloat(document.getElementById('rec-amount').value || '0');
    if (!amount || amount <= 0) return showToast('請輸入有效金額');

    const endType = document.getElementById('rec-end-type').value;
    const rule = {
      id: `rec_${Date.now()}`,
      type,
      currency,
      amount,
      category: document.getElementById('rec-category').value,
      subcategory: document.getElementById('rec-subcategory').value,
      fromAccount: type === 'expense' ? account : '',
      toAccount: type === 'income' ? account : '',
      note: document.getElementById('rec-note').value.trim(),
      frequency: document.getElementById('rec-frequency').value,
      startDate: isoToYYYYMMDD(document.getElementById('rec-start').value || todayISO()),
      endType,
      maxCount: endType === 'count' ? (parseInt(document.getElementById('rec-max-count').value || '1', 10) || 1) : 0,
      executedCount: 0,
      deadline: endType === 'deadline' ? isoToYYYYMMDD(document.getElementById('rec-deadline').value) : '',
      lastRunDate: '',
      active: true
    };

    await db.putOne('recurring', rule);
    state.recurring.push(rule);
    document.getElementById('modal-recurring').classList.add('hidden');
    await runRecurringCheck();
    syncRecurringIfConnected();
    renderAll();
    showToast('已儲存重複規則');
  });

  // Close Modals
  document.querySelectorAll('.modal-close').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.getElementById(btn.dataset.close).classList.add('hidden');
    });
  });

  // Apps Script Bridge Sync Actions
  document.getElementById('btn-save-bridge').addEventListener('click', async () => {
    const url = document.getElementById('cfg-webapp-url').value.trim();
    const token = document.getElementById('cfg-token').value.trim();
    if (!url || !token) return showToast('請填入 Apps Script 網址與密碼');
    state.webAppUrl = url;
    state.secretToken = token;
    await db.setSetting('webAppUrl', url);
    await db.setSetting('secretToken', token);
    gsheet.configureBridge(url, token);
    updateSyncStatusText();
    await pullFromSheet(false);
  });

  document.getElementById('btn-upload-seed').addEventListener('click', async () => {
    const url = document.getElementById('cfg-webapp-url').value.trim();
    const token = document.getElementById('cfg-token').value.trim();
    if (!url || !token) return showToast('請先填入 Apps Script 網址與密碼');
    state.webAppUrl = url;
    state.secretToken = token;
    await db.setSetting('webAppUrl', url);
    await db.setSetting('secretToken', token);
    gsheet.configureBridge(url, token);

    if (state.transactions.length === 0) {
      showToast('正在載入 2016+ 初始紀錄...', 5000);
      await loadSeedData(true);
      populateYearSelect();
      renderAll();
    }

    showToast('準備分批上傳 2016+ 紀錄至 Google Sheet...', 10000);
    try {
      const res = await gsheet.uploadSeedToSheet(
        state.transactions,
        state.categories,
        state.recurring,
        (done, total) => showToast(`正在上傳至 Google Sheet：${done.toLocaleString()} / ${total.toLocaleString()} 筆`, 10000)
      );
      updateSyncStatusText();
      showToast(`上傳完成！共寫入 ${res.count.toLocaleString()} 筆紀錄`);
    } catch (err) {
      showToast(`上傳失敗：${err.message}`, 6000);
    }
  });

  document.getElementById('btn-sync-now').addEventListener('click', () => pullFromSheet(false));

  // Data Tools
  document.getElementById('btn-load-seed').addEventListener('click', async () => {
    if (!confirm('確定重新載入 2016+ 初始紀錄？這會覆蓋目前的本機快取。')) return;
    await loadSeedData(false);
    populateYearSelect();
    renderAll();
  });

  document.getElementById('btn-export-csv').addEventListener('click', () => {
    const header = ['Id', '幣別', '金額', '分類', '子分類', '日期', '付款(轉出)', '收款(轉入)', '備註', 'Periodic', '匯率', 'HKD金額'];
    const lines = [header.join(',')];
    for (const tx of state.transactions) {
      const row = [
        tx.id, tx.currency, tx.amount, tx.category, tx.subcategory, tx.date,
        tx.fromAccount, tx.toAccount, `"${(tx.note || '').replaceAll('"', '""')}"`,
        tx.periodic || '', tx.rate || 1, tx.hkdAmount || tx.amount
      ];
      lines.push(row.join(','));
    }
    const blob = new Blob(['\ufeff' + lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `my-ledger-${todayISO()}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  });

  document.getElementById('btn-reset-local').addEventListener('click', async () => {
    if (!confirm('確定清除本機所有快取資料？')) return;
    await db.clearAllStores();
    await loadLocalData();
    renderAll();
    showToast('已清除本機資料');
  });
}

init();
