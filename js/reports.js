let categoryChart = null;
let trendChart = null;

const PALETTE = [
  '#38bdf8', '#fb7185', '#34d399', '#a78bfa', '#fbbf24',
  '#f472b6', '#2dd4bf', '#60a5fa', '#fb923c', '#94a3b8'
];

export function formatHKD(val) {
  const num = Math.round(Number(val) || 0);
  return '$' + num.toLocaleString('en-HK', { minimumFractionDigits: 0, maximumFractionDigits: 0 });
}

export function formatRecordAmount(val) {
  const num = Number(val) || 0;
  return num.toLocaleString('en-HK', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
}

function txAffectsAccount(tx, accountFilter) {
  return tx.fromAccount === accountFilter || tx.toAccount === accountFilter;
}

export function renderReports(transactions, state, onTrendSelect) {
  const { accountFilter, periodType, yearVal, monthNumVal, reportTxType, trendCat, trendSub } = state;

  const periodPrefix =
    periodType === 'month' ? `${yearVal}${monthNumVal}` :
    periodType === 'year' ? yearVal : '';

  const filtered = transactions.filter((tx) => {
    if (!txAffectsAccount(tx, accountFilter)) return false;
    if (periodPrefix && !(tx.date || '').startsWith(periodPrefix)) return false;
    return true;
  });

  let totalIncome = 0;
  let totalExpense = 0;
  for (const tx of filtered) {
    const hkd = Number(tx.hkdAmount) || 0;
    if (tx.type === 'income') totalIncome += hkd;
    else if (tx.type === 'expense') totalExpense += hkd;
    else if (tx.type === 'transfer') {
      if (tx.toAccount === accountFilter) totalIncome += hkd;
      if (tx.fromAccount === accountFilter) totalExpense += hkd;
    }
  }

  document.getElementById('kpi-income').textContent = formatHKD(totalIncome);
  document.getElementById('kpi-expense').textContent = formatHKD(totalExpense);
  const net = totalIncome - totalExpense;
  const netEl = document.getElementById('kpi-net');
  netEl.textContent = (net >= 0 ? '+' : '-') + formatHKD(Math.abs(net));

  // Category Breakdown (rounded to integer HKD)
  const catTotals = {};
  const subTotalsByCat = {};
  for (const tx of filtered) {
    if (tx.type !== reportTxType) continue;
    const hkd = Number(tx.hkdAmount) || 0;
    const cat = tx.category || 'Others';
    const sub = tx.subcategory || '（無子分類）';
    catTotals[cat] = (catTotals[cat] || 0) + hkd;
    if (!subTotalsByCat[cat]) subTotalsByCat[cat] = {};
    subTotalsByCat[cat][sub] = (subTotalsByCat[cat][sub] || 0) + hkd;
  }

  const sortedCats = Object.entries(catTotals).sort((a, b) => b[1] - a[1]);
  const grandTotal = sortedCats.reduce((sum, [, v]) => sum + v, 0);

  const labels = sortedCats.map(([k]) => k);
  const values = sortedCats.map(([, v]) => Math.round(v));

  const ctxCat = document.getElementById('chart-category').getContext('2d');
  if (categoryChart) categoryChart.destroy();
  if (window.Chart) {
    categoryChart = new window.Chart(ctxCat, {
      type: 'doughnut',
      data: {
        labels,
        datasets: [{
          data: values,
          backgroundColor: labels.map((_, i) => PALETTE[i % PALETTE.length]),
          borderWidth: 0
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        cutout: '62%',
        plugins: {
          legend: {
            position: 'right',
            labels: { color: '#cbd5e1', boxWidth: 12, font: { size: 11 } }
          }
        }
      }
    });
  }

  const listEl = document.getElementById('category-breakdown-list');
  listEl.innerHTML = '';
  if (sortedCats.length === 0) {
    listEl.innerHTML = '<p class="muted-text">此期間暫無紀錄</p>';
  } else {
    sortedCats.forEach(([cat, val], idx) => {
      const pct = grandTotal > 0 ? ((val / grandTotal) * 100).toFixed(0) : '0';
      const color = PALETTE[idx % PALETTE.length];
      const item = document.createElement('div');
      item.className = 'breakdown-item';
      item.innerHTML = `
        <div class="breakdown-top">
          <span><strong>${cat}</strong> <small class="muted-text">(${pct}%)</small></span>
          <span>${formatHKD(val)} ›</span>
        </div>
        <div class="progress-track">
          <div class="progress-fill" style="width:${pct}%;background:${color}"></div>
        </div>
      `;
      item.addEventListener('click', () => {
        showSubcategoryDrilldown(cat, subTotalsByCat[cat] || {}, val, color, onTrendSelect);
        if (onTrendSelect) onTrendSelect(cat, 'ALL');
      });
      listEl.appendChild(item);
    });
  }

  renderTrendChart(transactions, accountFilter, trendCat, trendSub);
}

function showSubcategoryDrilldown(cat, subMap, catTotal, color, onTrendSelect) {
  const card = document.getElementById('subcategory-drilldown-card');
  const title = document.getElementById('drilldown-title');
  const list = document.getElementById('subcategory-breakdown-list');

  title.textContent = `${cat} — 子分類明細（點擊看 12 個月趨勢）`;
  list.innerHTML = '';

  const sorted = Object.entries(subMap).sort((a, b) => b[1] - a[1]);
  for (const [sub, val] of sorted) {
    const pct = catTotal > 0 ? ((val / catTotal) * 100).toFixed(0) : '0';
    const row = document.createElement('div');
    row.className = 'breakdown-item';
    row.innerHTML = `
      <div class="breakdown-top">
        <span>${sub} <small class="muted-text">(${pct}%)</small></span>
        <span>${formatHKD(val)} ›</span>
      </div>
      <div class="progress-track">
        <div class="progress-fill" style="width:${pct}%;background:${color}"></div>
      </div>
    `;
    row.addEventListener('click', () => {
      if (onTrendSelect) {
        onTrendSelect(cat, sub === '（無子分類）' ? 'ALL' : sub);
        document.getElementById('chart-trend').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
    });
    list.appendChild(row);
  }
  card.classList.remove('hidden');
}

function renderTrendChart(transactions, accountFilter, trendCat = 'ALL', trendSub = 'ALL') {
  const now = new Date();
  const months = [];
  for (let i = 11; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const ym = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}`;
    const label = `${d.getFullYear().toString().slice(2)}/${String(d.getMonth() + 1).padStart(2, '0')}`;
    months.push({ ym, label, income: 0, expense: 0, focused: 0 });
  }

  const map = Object.fromEntries(months.map((m) => [m.ym, m]));
  for (const tx of transactions) {
    if (!txAffectsAccount(tx, accountFilter)) continue;
    const ym = (tx.date || '').slice(0, 6);
    const bucket = map[ym];
    if (!bucket) continue;
    const hkd = Number(tx.hkdAmount) || 0;

    if (trendCat === 'ALL') {
      if (tx.type === 'income') bucket.income += hkd;
      else if (tx.type === 'expense') bucket.expense += hkd;
    } else if (tx.category === trendCat) {
      if (trendSub === 'ALL' || tx.subcategory === trendSub) {
        bucket.focused += hkd;
      }
    }
  }

  const titleEl = document.getElementById('trend-title');
  const resetBtn = document.getElementById('btn-reset-trend');
  const summaryEl = document.getElementById('trend-summary');
  const ctx = document.getElementById('chart-trend').getContext('2d');
  if (trendChart) trendChart.destroy();

  let datasets = [];
  if (trendCat === 'ALL') {
    titleEl.textContent = `近 12 個月收支趨勢 (${accountFilter})`;
    resetBtn.classList.add('hidden');
    const totInc = months.reduce((s, m) => s + m.income, 0);
    const totExp = months.reduce((s, m) => s + m.expense, 0);
    summaryEl.textContent = `12 個月總收入 ${formatHKD(totInc)} · 總支出 ${formatHKD(totExp)}`;
    datasets = [
      {
        label: '收入',
        data: months.map((m) => Math.round(m.income)),
        backgroundColor: '#34d399',
        borderRadius: 4
      },
      {
        label: '支出',
        data: months.map((m) => Math.round(m.expense)),
        backgroundColor: '#fb7185',
        borderRadius: 4
      }
    ];
  } else {
    const titleLabel = trendSub === 'ALL' ? trendCat : `${trendCat} · ${trendSub}`;
    titleEl.textContent = `近 12 個月趨勢：${titleLabel}`;
    resetBtn.classList.remove('hidden');
    const totFocused = months.reduce((s, m) => s + m.focused, 0);
    const avgFocused = totFocused / 12;
    summaryEl.textContent = `${accountFilter} · 12 個月合計 ${formatHKD(totFocused)}（月均 ${formatHKD(avgFocused)}）`;
    datasets = [
      {
        label: titleLabel,
        data: months.map((m) => Math.round(m.focused)),
        backgroundColor: '#38bdf8',
        borderRadius: 4
      }
    ];
  }

  if (window.Chart) {
    trendChart = new window.Chart(ctx, {
      type: 'bar',
      data: {
        labels: months.map((m) => m.label),
        datasets
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { labels: { color: '#cbd5e1', boxWidth: 12 } }
        },
        scales: {
          x: { ticks: { color: '#94a3b8', font: { size: 10 } }, grid: { display: false } },
          y: { ticks: { color: '#94a3b8', font: { size: 10 } }, grid: { color: 'rgba(148,163,184,0.1)' } }
        }
      }
    });
  }
}
