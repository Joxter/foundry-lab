// Поиск без Foundry — чтобы проверять в node: node modules/staart/search.test.mjs

const isWord = c => /[\p{L}\p{N}]/u.test(c);

// Совпадение запроса q с названием t (оба в нижнем регистре). hits — диапазоны [от, до) для подсветки.
// Подстрока ценится выше всего (в начале > с начала слова > в середине), иначе буквы по порядку:
// 0.2…0.5 в зависимости от того, сколько букв попало на начала слов или идёт подряд.
// Короткое название чуть выше длинного при прочих равных.
export function fuzzy(q, t) {
  const i = t.indexOf(q);
  if (i >= 0) {
    const s = i === 0 ? (q.length === t.length ? 1.05 : 1) : !isWord(t[i - 1]) ? 0.85 : 0.6;
    return { score: s - t.length * 0.001, hits: [[i, i + q.length]] };
  }
  // ponytail: жадно берём первое вхождение буквы, лучшее размещение не ищем
  const hits = [];
  let j = 0, good = 0, n = 0;
  for (const c of q) {
    if (c === " ") continue;
    j = t.indexOf(c, j);
    if (j < 0) return null;
    const last = hits.at(-1);
    n++;
    if (j === 0 || !isWord(t[j - 1]) || last?.[1] === j) good++;
    if (last?.[1] === j) last[1]++;
    else hits.push([j, j + 1]);
    j++;
  }
  return { score: 0.2 + 0.3 * good / n - t.length * 0.001, hits };
}

// Опечатки: сколько правок отделяет q от лучшего куска t — лишняя, пропущенная или заменённая буква,
// две соседние переставлены. Алгоритм Sellers (приблизительный поиск подстроки) с расстоянием OSA
// (Дамерау–Левенштейн с перестановкой соседних): как Левенштейн, но кусок t начинается и кончается где угодно.
// Строки таблицы переиспользуются — без мусора на каждое нажатие. Больше max правок → null.
let r0 = [], r1 = [], r2 = [];
export function typos(q, t, max) {
  const n = q.length;
  // Буква запроса, которой нет в t, — минимум одна правка: таких больше max — считать незачем
  let absent = 0;
  for (const c of q) if (t.indexOf(c) < 0 && ++absent > max) return null;
  for (let i = 0; i <= n; i++) r1[i] = i; // строка для пустого куска t: все буквы q лишние
  let best = n;
  for (let j = 1; j <= t.length; j++) {
    [r0, r1, r2] = [r1, r2, r0]; // r0 — строка j-1, r1 — текущая, r2 — j-2
    r1[0] = 0; // кусок может начинаться где угодно
    for (let i = 1; i <= n; i++) {
      let v = Math.min(r0[i] + 1, r1[i - 1] + 1, r0[i - 1] + (q[i - 1] === t[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && q[i - 1] === t[j - 2] && q[i - 2] === t[j - 1]) v = Math.min(v, r2[i - 2] + 1);
      r1[i] = v;
    }
    if (r1[n] < best) best = r1[n];
  }
  return best <= max ? best : null;
}

// Запись e: lname — название, lsub — подпись (тип, школа, компендиум), ltext — описание; всё в нижнем регистре.
// Хорошее совпадение по названию > все слова в подписи (0.3) > слабое по названию >
// опечатка в названии (0.25 / 0.18) > все слова в описании (0.12). Таблица — notes/dicecast.md.
export function match(e, q) {
  const words = q.split(/\s+/);
  const n = fuzzy(q, e.lname);
  if (n && n.score >= 0.3) return n;
  if (q.length >= 2 && words.every(w => e.lsub.includes(w))) return { score: 0.3 };
  if (n) return n;
  if (q.length >= 4) {
    const d = typos(q, e.lname, q.length >= 8 ? 2 : 1);
    if (d) return { score: d === 1 ? 0.25 : 0.18 };
  }
  if (q.length >= 3 && words.every(w => e.ltext.includes(w))) return { score: 0.12, snip: words[0] };
  return null;
}

// Набрано в русской раскладке — пробуем ещё и как латиницу («ашкуифдд» → «fireball»)
const RU = "йцукенгшщзхъфывапролджэячсмитьбю", EN = "qwertyuiop[]asdfghjkl;'zxcvbnm,.";
export const variants = q => /[а-яё]/.test(q) ? [q, [...q].map(c => EN[RU.indexOf(c)] ?? c).join("")] : [q];

// Текст описания без HTML и разметки ссылок Foundry: @UUID[…]{Подпись} → Подпись, &Reference[prone] → prone,
// [[/damage 2d6 fire]] → 2d6 fire
export const plain = html => !html ? "" : html
  .replace(/@\w+\[[^\]]*\]\{([^}]*)\}/g, "$1")
  .replace(/@UUID\[[^\]]*\]/g, "")
  .replace(/[@&]\w+\[([^\]]*)\]/g, "$1")
  .replace(/\[\[(?:\/\w+\s*)?([^\]]*)\]\]/g, "$1")
  .replace(/<[^>]*>/g, " ")
  .replace(/&amp;/g, "&").replace(/&[a-z]+;/g, " ")
  .replace(/\s+/g, " ").trim();
