let webAppUrl = '';
let secretToken = '';

export function configureBridge(url, token) {
  webAppUrl = (url || '').trim();
  secretToken = (token || '').trim();
}

export function isConfigured() {
  return Boolean(webAppUrl && secretToken);
}

async function callBridge(action, payload = {}) {
  if (!isConfigured()) throw new Error('尚未設定 Google Apps Script 網址與密碼');
  const res = await fetch(webAppUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({ action, token: secretToken, ...payload })
  });
  if (!res.ok) {
    throw new Error(`同步失敗 (${res.status})`);
  }
  const data = await res.json();
  if (!data.ok) {
    throw new Error(data.error || 'Apps Script 回傳錯誤');
  }
  return data;
}

export async function pullAllFromSheet() {
  return callBridge('pullAll');
}

export async function uploadSeedToSheet(transactions, categories, recurring, onProgress) {
  const CHUNK_SIZE = 2000;
  const firstBatch = transactions.slice(0, CHUNK_SIZE);
  if (onProgress) onProgress(firstBatch.length, transactions.length);
  await callBridge('initAndUploadSeed', {
    transactions: firstBatch,
    categories,
    recurring
  });

  for (let i = CHUNK_SIZE; i < transactions.length; i += CHUNK_SIZE) {
    const batch = transactions.slice(i, i + CHUNK_SIZE);
    await callBridge('appendBatch', { transactions: batch });
    if (onProgress) onProgress(Math.min(i + batch.length, transactions.length), transactions.length);
  }

  return { ok: true, count: transactions.length };
}

export async function appendTransactionToSheet(tx) {
  return callBridge('appendTx', { tx });
}

export async function updateTransactionInSheet(tx) {
  return callBridge('updateTx', { tx });
}

export async function deleteTransactionInSheet(id) {
  return callBridge('deleteTx', { id });
}

export async function syncCategoriesToSheet(categories) {
  return callBridge('syncCategories', { categories });
}

export async function renameCategoryInSheet(oldName, newName, categories) {
  return callBridge('renameCategory', { oldName, newName, categories });
}

export async function renameSubcategoryInSheet(catName, oldSub, newSub, categories) {
  return callBridge('renameSubcategory', { catName, oldSub, newSub, categories });
}

export async function syncRecurringToSheet(recurring) {
  return callBridge('syncRecurring', { recurring });
}
