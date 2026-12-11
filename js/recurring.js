import { getRateToHKD, calcHKD } from './fx.js';

function toYYYYMMDD(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}${m}${day}`;
}

function parseYYYYMMDD(str) {
  if (!str || str.length !== 8) return null;
  const y = Number(str.slice(0, 4));
  const m = Number(str.slice(4, 6)) - 1;
  const d = Number(str.slice(6, 8));
  return new Date(y, m, d);
}

function addInterval(date, frequency) {
  const next = new Date(date.getTime());
  if (frequency === 'daily') next.setDate(next.getDate() + 1);
  else if (frequency === 'weekly') next.setDate(next.getDate() + 7);
  else if (frequency === 'yearly') next.setFullYear(next.getFullYear() + 1);
  else next.setMonth(next.getMonth() + 1);
  return next;
}

/**
 * Evaluate all active recurring rules up to today's date,
 * generating any due transactions while respecting maxCount or deadline.
 */
export async function processDueRecurring(rules) {
  const todayStr = toYYYYMMDD(new Date());
  const generated = [];
  const updatedRules = [];

  for (const rule of rules) {
    const copy = { ...rule };
    if (copy.active === false) {
      updatedRules.push(copy);
      continue;
    }

    let nextDate = copy.lastRunDate
      ? addInterval(parseYYYYMMDD(copy.lastRunDate), copy.frequency || 'monthly')
      : parseYYYYMMDD(copy.startDate);

    if (!nextDate) {
      updatedRules.push(copy);
      continue;
    }

    while (toYYYYMMDD(nextDate) <= todayStr) {
      const dueStr = toYYYYMMDD(nextDate);

      if (copy.endType === 'deadline' && copy.deadline && dueStr > copy.deadline) {
        copy.active = false;
        break;
      }
      if (copy.endType === 'count' && copy.maxCount > 0 && (copy.executedCount || 0) >= copy.maxCount) {
        copy.active = false;
        break;
      }

      const rate = await getRateToHKD(copy.currency || 'HKD');
      const hkdAmount = calcHKD(copy.amount, rate);

      generated.push({
        id: `rec_${copy.id}_${dueStr}_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        uid: `rec_${copy.id}_${dueStr}`,
        type: copy.type,
        currency: copy.currency || 'HKD',
        amount: Number(copy.amount) || 0,
        rate,
        hkdAmount,
        category: copy.category,
        subcategory: copy.subcategory || '',
        date: dueStr,
        fromAccount: copy.type === 'expense' ? copy.fromAccount : '',
        toAccount: copy.type === 'income' ? copy.toAccount : '',
        note: copy.note ? `${copy.note} (自動重複)` : '自動重複項目',
        periodic: copy.id,
        time: '0900',
        status: ''
      });

      copy.executedCount = (copy.executedCount || 0) + 1;
      copy.lastRunDate = dueStr;
      nextDate = addInterval(nextDate, copy.frequency || 'monthly');
    }

    updatedRules.push(copy);
  }

  return { generated, updatedRules };
}
