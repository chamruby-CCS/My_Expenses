/**
 * 菜&虎記帳 — Google Apps Script Web App Bridge
 * 
 * 使用方式：
 * 1. 在你的 Google Sheet 點選「擴充功能」→「Apps Script」
 * 2. 將此檔案全部內容貼上並儲存
 * 3. 修改下方 SECRET_TOKEN 為你自己的密碼（例如 "my-secret-1234"）
 * 4. 點選右上角「部署」→「新增部署作業」→ 類型選「網頁應用程式」
 *    - 執行身分：我 (你的 Google 帳號)
 *    - 誰可以存取：所有人 (由 SECRET_TOKEN 密碼保護，只有知道密碼的你的 App 能讀寫)
 * 5. 複製產生的「網頁應用程式網址」，貼到記帳 App 的「設定」中即可免登入背景同步！
 */

const SECRET_TOKEN = 'CHANGE_ME_TO_YOUR_SECRET';

const TX_HEADERS = [
  'Id', '幣別', '金額', '分類', '子分類', '日期',
  '付款(轉出)', '收款(轉入)', '備註', 'Periodic',
  '匯率', 'HKD金額', 'uid', '時間', 'status'
];

function jsonResponse(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function doGet(e) {
  return jsonResponse({ ok: true, message: '菜&虎記帳 Apps Script 運作中' });
}

function doPost(e) {
  try {
    const payload = JSON.parse(e.postData.contents || '{}');
    if (payload.token !== SECRET_TOKEN) {
      return jsonResponse({ ok: false, error: '密碼 (Token) 錯誤' });
    }

    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const action = payload.action;

    if (action === 'initAndUploadSeed') {
      return jsonResponse(handleInitSeed(ss, payload));
    }
    if (action === 'appendBatch') {
      return jsonResponse(handleAppendBatch(ss, payload));
    }
    if (action === 'pullAll') {
      return jsonResponse(handlePullAll(ss));
    }
    if (action === 'appendTx') {
      return jsonResponse(handleAppendTx(ss, payload.tx));
    }
    if (action === 'updateTx') {
      return jsonResponse(handleUpdateTx(ss, payload.tx));
    }
    if (action === 'deleteTx') {
      return jsonResponse(handleDeleteTx(ss, payload.id));
    }
    if (action === 'syncCategories') {
      return jsonResponse(handleSyncCategories(ss, payload.categories || []));
    }
    if (action === 'renameCategory') {
      return jsonResponse(handleRenameCategory(ss, payload.oldName, payload.newName, payload.categories || []));
    }
    if (action === 'renameSubcategory') {
      return jsonResponse(handleRenameSubcategory(ss, payload.catName, payload.oldSub, payload.newSub, payload.categories || []));
    }
    if (action === 'syncRecurring') {
      return jsonResponse(handleSyncRecurring(ss, payload.recurring || []));
    }

    return jsonResponse({ ok: false, error: '未知的 action: ' + action });
  } catch (err) {
    return jsonResponse({ ok: false, error: String(err) });
  }
}

function ensureTabs(ss) {
  let txSheet = ss.getSheetByName('Transactions') || ss.getSheets()[0];
  if (txSheet.getName() !== 'Transactions' && txSheet.getLastRow() === 0) {
    txSheet.setName('Transactions');
  }
  if (txSheet.getLastRow() === 0) {
    txSheet.appendRow(TX_HEADERS);
    txSheet.hideColumns(11, 2); // 隱藏 K(匯率) 與 L(HKD金額)
  }

  let catSheet = ss.getSheetByName('Categories');
  if (!catSheet) {
    catSheet = ss.insertSheet('Categories');
    catSheet.appendRow(['Name', 'Type', 'Subcategories']);
  }

  let recSheet = ss.getSheetByName('Recurring');
  if (!recSheet) {
    recSheet = ss.insertSheet('Recurring');
    recSheet.appendRow([
      'Id', 'Type', 'Currency', 'Amount', 'Category', 'Subcategory',
      'FromAccount', 'ToAccount', 'Note', 'Frequency', 'StartDate',
      'EndType', 'MaxCount', 'ExecutedCount', 'Deadline', 'LastRunDate', 'Active'
    ]);
  }

  return { txSheet, catSheet, recSheet };
}

function txToRow(tx) {
  return [
    tx.id || '',
    tx.currency || 'HKD',
    tx.amount || 0,
    tx.category || '',
    tx.subcategory || '',
    tx.date || '',
    tx.fromAccount || '',
    tx.toAccount || '',
    tx.note || '',
    tx.periodic || '',
    tx.rate || 1,
    tx.hkdAmount || tx.amount || 0,
    tx.uid || tx.id || '',
    tx.time || '',
    tx.status || ''
  ];
}

function handleInitSeed(ss, payload) {
  const { txSheet } = ensureTabs(ss);
  const txs = payload.transactions || [];
  txSheet.clearContents();
  const rows = [TX_HEADERS].concat(txs.map(txToRow));
  txSheet.getRange(1, 1, rows.length, TX_HEADERS.length).setValues(rows);
  txSheet.hideColumns(11, 2);
  handleSyncCategories(ss, payload.categories || []);
  handleSyncRecurring(ss, payload.recurring || []);
  return { ok: true, count: txs.length };
}

function handleAppendBatch(ss, payload) {
  const { txSheet } = ensureTabs(ss);
  const txs = payload.transactions || [];
  if (txs.length > 0) {
    const startRow = txSheet.getLastRow() + 1;
    const rows = txs.map(txToRow);
    txSheet.getRange(startRow, 1, rows.length, TX_HEADERS.length).setValues(rows);
  }
  return { ok: true, count: txs.length };
}

function handlePullAll(ss) {
  const { txSheet, catSheet, recSheet } = ensureTabs(ss);
  const txValues = txSheet.getDataRange().getValues();
  const transactions = [];
  for (let i = 1; i < txValues.length; i++) {
    const r = txValues[i];
    if (!r[2] && r[2] !== 0) continue;
    const dateStr = String(r[5] || '');
    if (dateStr && dateStr < '20160101') continue;
    const curr = String(r[1] || 'HKD');
    const amount = Number(r[2]) || 0;
    const fromAcc = String(r[6] || '');
    const toAcc = String(r[7] || '');
    const rate = Number(r[10]) || (curr === 'HKD' ? 1 : 0.052);
    const hkdAmount = Number(r[11]) || Math.round(amount * rate * 100) / 100;
    let type = 'expense';
    if (toAcc && !fromAcc) type = 'income';
    transactions.push({
      id: String(r[0] || ('row_' + i)),
      uid: String(r[12] || r[0] || ('row_' + i)),
      type: type,
      currency: curr,
      amount: amount,
      rate: rate,
      hkdAmount: hkdAmount,
      category: String(r[3] || 'Others'),
      subcategory: String(r[4] || ''),
      date: dateStr,
      fromAccount: fromAcc,
      toAccount: toAcc,
      note: String(r[8] || ''),
      periodic: String(r[9] || ''),
      time: String(r[13] || ''),
      status: String(r[14] || '')
    });
  }

  const catValues = catSheet.getDataRange().getValues();
  const categories = [];
  for (let i = 1; i < catValues.length; i++) {
    const r = catValues[i];
    if (!r[0]) continue;
    categories.push({
      name: String(r[0]),
      type: String(r[1] || 'expense'),
      subcategories: String(r[2] || '').split(',').map(s => s.trim()).filter(Boolean)
    });
  }

  const recValues = recSheet.getDataRange().getValues();
  const recurring = [];
  for (let i = 1; i < recValues.length; i++) {
    const r = recValues[i];
    if (!r[0]) continue;
    recurring.push({
      id: String(r[0]),
      type: String(r[1] || 'expense'),
      currency: String(r[2] || 'HKD'),
      amount: Number(r[3]) || 0,
      category: String(r[4] || ''),
      subcategory: String(r[5] || ''),
      fromAccount: String(r[6] || ''),
      toAccount: String(r[7] || ''),
      note: String(r[8] || ''),
      frequency: String(r[9] || 'monthly'),
      startDate: String(r[10] || ''),
      endType: String(r[11] || 'never'),
      maxCount: Number(r[12]) || 0,
      executedCount: Number(r[13]) || 0,
      deadline: String(r[14] || ''),
      lastRunDate: String(r[15] || ''),
      active: r[16] !== false && String(r[16]) !== 'false'
    });
  }

  return { ok: true, transactions, categories, recurring };
}

function handleAppendTx(ss, tx) {
  const { txSheet } = ensureTabs(ss);
  txSheet.appendRow(txToRow(tx));
  return { ok: true };
}

function handleUpdateTx(ss, tx) {
  const { txSheet } = ensureTabs(ss);
  const values = txSheet.getDataRange().getValues();
  for (let i = 1; i < values.length; i++) {
    if (String(values[i][0]) === String(tx.id)) {
      txSheet.getRange(i + 1, 1, 1, TX_HEADERS.length).setValues([txToRow(tx)]);
      return { ok: true };
    }
  }
  return { ok: false, error: '找不到該筆紀錄' };
}

function handleDeleteTx(ss, id) {
  const { txSheet } = ensureTabs(ss);
  const values = txSheet.getDataRange().getValues();
  for (let i = 1; i < values.length; i++) {
    if (String(values[i][0]) === String(id)) {
      txSheet.deleteRow(i + 1);
      return { ok: true };
    }
  }
  return { ok: true };
}

function handleSyncCategories(ss, categories) {
  const { catSheet } = ensureTabs(ss);
  catSheet.clearContents();
  const rows = [['Name', 'Type', 'Subcategories']].concat(
    categories.map(c => [c.name, c.type, (c.subcategories || []).join(', ')])
  );
  catSheet.getRange(1, 1, rows.length, 3).setValues(rows);
  return { ok: true };
}

function handleRenameCategory(ss, oldName, newName, categories) {
  const { txSheet } = ensureTabs(ss);
  const lastRow = txSheet.getLastRow();
  if (lastRow > 1) {
    const catRange = txSheet.getRange(2, 4, lastRow - 1, 1);
    const vals = catRange.getValues();
    let changed = false;
    for (let i = 0; i < vals.length; i++) {
      if (String(vals[i][0]) === oldName) {
        vals[i][0] = newName;
        changed = true;
      }
    }
    if (changed) catRange.setValues(vals);
  }
  handleSyncCategories(ss, categories);
  return { ok: true };
}

function handleRenameSubcategory(ss, catName, oldSub, newSub, categories) {
  const { txSheet } = ensureTabs(ss);
  const lastRow = txSheet.getLastRow();
  if (lastRow > 1) {
    const range = txSheet.getRange(2, 4, lastRow - 1, 2);
    const vals = range.getValues();
    let changed = false;
    for (let i = 0; i < vals.length; i++) {
      if (String(vals[i][0]) === catName && String(vals[i][1]) === oldSub) {
        vals[i][1] = newSub;
        changed = true;
      }
    }
    if (changed) range.setValues(vals);
  }
  handleSyncCategories(ss, categories);
  return { ok: true };
}

function handleSyncRecurring(ss, recurring) {
  const { recSheet } = ensureTabs(ss);
  recSheet.clearContents();
  const header = [
    'Id', 'Type', 'Currency', 'Amount', 'Category', 'Subcategory',
    'FromAccount', 'ToAccount', 'Note', 'Frequency', 'StartDate',
    'EndType', 'MaxCount', 'ExecutedCount', 'Deadline', 'LastRunDate', 'Active'
  ];
  const rows = [header].concat(
    recurring.map(r => [
      r.id, r.type, r.currency, r.amount || 0, r.category, r.subcategory || '',
      r.fromAccount || '', r.toAccount || '', r.note || '', r.frequency || 'monthly',
      r.startDate || '', r.endType || 'never', r.maxCount || 0,
      r.executedCount || 0, r.deadline || '', r.lastRunDate || '', r.active !== false
    ])
  );
  recSheet.getRange(1, 1, rows.length, header.length).setValues(rows);
  return { ok: true };
}
