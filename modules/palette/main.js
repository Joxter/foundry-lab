import { match, variants, plain } from "./search.js";

const ID = "lab-palette";

// CSS ядро перезагружает само, на JS — перезагружаем страницу.
Hooks.on("hotReload", ({ packageId, extension }) => {
  if (packageId === ID && extension === "js") location.reload();
});

const esc = foundry.utils.escapeHTML;
const L = s => s ? game.i18n.localize(s) : "";
const fmt = n => (n >= 0 ? "+" : "−") + Math.abs(n);
const adv = m => m > 0 ? { advantage: true } : m < 0 ? { disadvantage: true } : {};
// Shift — преимущество, Ctrl/Cmd — помеха (как в Foundry и staart)
const modeOf = ev => ev.shiftKey ? 1 : (ev.ctrlKey || ev.metaKey) ? -1 : 0;
const NO_DIALOG = { configure: false };
const LIMIT = 50, RECENT = 20, RECENT_BONUS = 0.2;

// Добавка к баллу совпадения по источнику. Точное имя из компендиума (≈1.1) обгоняет слабое совпадение
// у себя (0.2…0.5 + 0.6), но любое хорошее совпадение у себя выше компендиума. Таблица — notes/palette.md.
const TIER = { own: 0.6, world: 0.3, pack: 0.1, bestiary: 0 };

// Компендиумы, которые только засоряют выдачу; при правилах 2024 — ещё и паки SRD 5.1
const SKIP = new Set(["dnd5e.monsterfeatures", "dnd5e.monsterfeatures24", "dnd5e.tradegoods"]);
const legacy = p => p.metadata.flags?.dnd5e?.sourceBook === "SRD 5.1" || p.collection === "dnd5e.rules";

const CR = { 0.125: "1/8", 0.25: "1/4", 0.5: "1/2" };
const itemHint = d => d.type === "spell"
  ? `${L(CONFIG.DND5E.spellLevels[d.system?.level])} · ${L(CONFIG.DND5E.spellSchools[d.system?.school]?.label)}`
  : L(CONFIG.Item.typeLabels[d.type]);
const actorHint = d => {
  const cr = d.system?.details?.cr, type = L(CONFIG.DND5E.creatureTypes[d.system?.details?.type?.value]?.label);
  return cr != null ? `CR ${CR[cr] ?? cr}${type ? ` · ${type}` : ""}` : L(CONFIG.Actor.typeLabels[d.type]);
};

async function openUuid(uuid) {
  const doc = await fromUuid(uuid);
  if (doc instanceof JournalEntryPage) return doc.parent.sheet.render({ force: true, pageId: doc.id });
  doc?.sheet.render(true);
}

// --- записи ---
// { id, name, img, hint, tier, html, use(mode)?, open()?, buttons?: [[подпись, fn(mode)]] }
// prep добавляет поля для поиска; html (описание) превращается в text.

function prep(e) {
  e.text = plain(e.html);
  delete e.html;
  e.lname = e.name.toLowerCase();
  e.lsub = (e.hint ?? "").toLowerCase();
  e.ltext = e.text.toLowerCase();
  return e;
}

const docEntry = (d, tier, hint, html) => ({ id: d.uuid, name: d.name, img: d.img, hint, tier, html, open: () => openUuid(d.uuid) });
const pageEntry = (p, tier, hint) => ({ id: p.uuid, name: p.name, img: "icons/svg/book.svg", hint, tier, html: p.text?.content, open: () => openUuid(p.uuid) });

// Свой персонаж: броски d20, затем все предметы (инвентарь, умения, спелы)
function ownEntries(actor) {
  if (!actor?.system?.abilities) return [];
  const s = actor.system, out = [];
  const d20 = (id, name, hint, img, roll, ref) => out.push({
    id, name, hint, img, tier: TIER.own, use: roll, open: ref && (() => openUuid(ref)),
    buttons: [["▼", () => roll(-1)], ["▲", () => roll(1)]],
  });

  for (const [k, sk] of Object.entries(s.skills ?? {})) {
    const c = CONFIG.DND5E.skills[k];
    d20(`skill:${k}`, L(c?.label) || k, `Skill · ${sk.ability?.toUpperCase()} ${fmt(sk.total)}`, c?.icon,
      m => actor.rollSkill({ skill: k, ...adv(m) }, NO_DIALOG), c?.reference);
  }
  for (const [k, a] of Object.entries(s.abilities)) {
    const c = CONFIG.DND5E.abilities[k], name = L(c?.label) || k;
    d20(`check:${k}`, `${name} check`, `${k.toUpperCase()} ${fmt(a.mod)}`, c?.icon,
      m => actor.rollAbilityCheck({ ability: k, ...adv(m) }, NO_DIALOG), c?.reference);
    d20(`save:${k}`, `${name} save`, `${k.toUpperCase()} save ${fmt(a.save.value)}`, c?.icon,
      m => actor.rollSavingThrow({ ability: k, ...adv(m) }, NO_DIALOG), c?.reference);
  }
  d20("other:init", "Initiative", "Roll", "icons/svg/d20.svg", m => actor.rollInitiativeDialog(adv(m), NO_DIALOG));
  d20("other:conc", "Concentration", "Roll", "icons/svg/d20.svg", m => actor.rollConcentration(adv(m), NO_DIALOG));
  d20("other:death", "Death save", "Roll", "icons/svg/d20.svg", m => actor.rollDeathSave(adv(m), NO_DIALOG));
  out.push({ id: "other:hitdie", name: "Hit die", hint: "Roll", img: "icons/svg/d20.svg", tier: TIER.own,
    use: () => actor.rollHitDie({}, NO_DIALOG) });

  // Спел, выданный умением (Mage Hand от Legerdemain), лежит рядом с обычной копией. Оставляем выданную,
  // обычную прячем — как в staart.
  const cachedFor = i => !!i.getFlag("dnd5e", "cachedFor");
  const cachedIds = new Set(actor.items.filter(cachedFor).map(i => i.system.identifier));
  for (const item of actor.items) {
    if (item.type === "spell" && !cachedFor(item) && cachedIds.has(item.system.identifier)) continue;
    const acts = item.system.activities;
    const atk = acts?.getByType("attack")[0];
    const dmg = atk ?? acts?.find(a => a.damage?.parts?.length);
    const buttons = [];
    if (atk) buttons.push(["Attack", m => atk.rollAttack(adv(m), NO_DIALOG)]);
    if (dmg) buttons.push(["Damage", () => dmg.rollDamage({}, NO_DIALOG)]);
    out.push({ ...docEntry(item, TIER.own, itemHint(item), item.system.description?.value),
      use: acts?.size ? () => item.use() : null, open: () => item.sheet.render(true), buttons });
  }
  return out;
}

// Мир: то, что этот пользователь видит в боковой панели
function worldEntries() {
  const out = [];
  for (const d of game.items) if (d.visible) out.push(docEntry(d, TIER.world, itemHint(d), d.system.description?.value));
  for (const d of game.actors) if (d.visible) out.push(docEntry(d, TIER.world, actorHint(d), d.system.details?.biography?.value));
  for (const j of game.journal) {
    if (!j.visible) continue;
    for (const p of j.pages) if (p.testUserPermission(game.user, "OBSERVER")) out.push(pageEntry(p, TIER.world, j.name));
  }
  return out;
}

// Компендиумы: у предметов и актёров — лёгкий индекс с нужными полями, сам документ грузим при открытии.
// У журналов индекс страниц не отдаётся, поэтому журналы грузим целиком.
// ponytail: грузим раз за сессию и не следим за правками компендиумов; ускорить первый запуск — кеш в IndexedDB.
async function loadPack(pack) {
  const label = pack.metadata.label;
  try {
    switch (pack.documentName) {
      case "Item": return (await pack.getIndex({ fields: ["system.description.value", "system.level", "system.school"] }))
        .map(d => docEntry(d, TIER.pack, `${itemHint(d)} · ${label}`, d.system?.description?.value));
      case "Actor": return (await pack.getIndex({ fields: ["system.details.cr", "system.details.type.value", "system.details.biography.value"] }))
        .map(d => docEntry(d, TIER.bestiary, `${actorHint(d)} · ${label}`, d.system?.details?.biography?.value));
      case "JournalEntry": return (await pack.getDocuments())
        .flatMap(j => j.pages.map(p => pageEntry(p, TIER.pack, `${j.name} · ${label}`)));
    }
  } catch (err) {
    console.warn(`${ID} | ${pack.collection}`, err);
  }
  return [];
}

let packsLoading = null;
const loadPacks = () => packsLoading ??= Promise.all(game.packs
  .filter(p => p.visible && !SKIP.has(p.collection) && !(dnd5e.settings.rulesVersion === "modern" && legacy(p)))
  .map(loadPack)).then(all => all.flat().map(prep));

// --- кеш ---
// Свои и мировые записи пересобираются при следующем открытии, если что-то поменялось или сменился персонаж.
// Пока окно открыто, ищем по старым: хуки в бою срабатывают постоянно.

let local = [], stale = true, localActor = null, remote = [];
// Выбранный токен → назначенный персонаж → единственный свой персонаж (не у мастера: ему принадлежат все)
const actorNow = () => {
  const own = game.user.isGM ? [] : game.actors.filter(a => a.type === "character" && a.isOwner);
  return canvas?.tokens?.controlled?.[0]?.actor ?? game.user.character ?? (own.length === 1 ? own[0] : null);
};
function refreshLocal() {
  const actor = actorNow();
  if (!stale && actor === localActor) return;
  stale = false;
  localActor = actor;
  local = [...ownEntries(actor), ...worldEntries()].map(prep);
}
for (const doc of ["Actor", "Item", "JournalEntry", "JournalEntryPage"]) {
  for (const op of ["create", "update", "delete"]) Hooks.on(op + doc, () => { stale = true; });
}

const recent = () => game.settings.get(ID, "recent");
const remember = id => game.settings.set(ID, "recent", [id, ...recent().filter(x => x !== id)].slice(0, RECENT));

function search(raw) {
  const q = raw.trim().toLowerCase();
  const all = local.concat(remote);
  if (!q) return recent().map(id => all.find(e => e.id === id)).filter(Boolean).map(e => ({ e }));
  const qs = variants(q), rec = new Set(recent()), res = [];
  for (const e of all) {
    let m = null;
    for (const v of qs) {
      const x = match(e, v);
      if (x && (!m || x.score > m.score)) m = x;
    }
    if (m) res.push({ e, m, s: m.score + e.tier + (rec.has(e.id) ? RECENT_BONUS : 0) });
  }
  return res.sort((a, b) => b.s - a.s).slice(0, LIMIT);
}

// --- окно ---

const mark = (s, hits = []) => {
  let out = "", k = 0;
  for (const [a, b] of hits) { out += esc(s.slice(k, a)) + `<mark>${esc(s.slice(a, b))}</mark>`; k = b; }
  return out + esc(s.slice(k));
};
// Кусок описания вокруг найденного слова — видно, почему запись в выдаче
const snippet = (e, w) => {
  const i = e.ltext.indexOf(w), a = Math.max(0, i - 40);
  return (a ? "…" : "") + mark(e.text.slice(a, i + 80), [[i - a, i - a + w.length]]);
};

let dialog, input, list, results = [], sel = 0;

function render() {
  const q = input.value.trim();
  results = search(q);
  sel = 0;
  const noActor = localActor ? "" : `<li class="note">No character: select a token or assign one in User Configuration</li>`;
  const clear = !q && results.length ? `<li class="note"><button tabindex="-1" data-clear>Clear history</button></li>` : "";
  list.innerHTML = noActor + (results.map(({ e, m }, i) => `<li data-i="${i}"${i ? "" : ' class="sel"'}>
    <img src="${esc(e.img ?? "icons/svg/book.svg")}" loading="lazy">
    <div class="name">${mark(e.name, m?.hits)}${m?.snip ? `<small>${snippet(e, m.snip)}</small>` : ""}</div>
    <span class="hint">${esc(e.hint ?? "")}</span>
    ${(e.buttons ?? []).map(([label], b) => `<button tabindex="-1" data-b="${b}">${label}</button>`).join("")}
  </li>`).join("") + clear || `<li class="note">${q ? "Nothing found" : "Type to search: spells, items, skills, rules, monsters"}</li>`);
}

function move(d) {
  if (!results.length) return;
  const rows = list.querySelectorAll("li[data-i]");
  rows[sel].classList.remove("sel");
  sel = (sel + d + results.length) % results.length;
  rows[sel].classList.add("sel");
  rows[sel].scrollIntoView({ block: "nearest" });
}

// Enter / клик: основное действие и закрыть. Alt — открыть лист или справку вместо действия.
function run(e, ev) {
  remember(e.id);
  dialog.close();
  if (ev.altKey || !e.use) e.open?.();
  else e.use(modeOf(ev));
}

function toggle() {
  if (dialog.open) return dialog.close();
  refreshLocal();
  dialog.showModal();
  input.select();
  render();
  loadPacks().then(r => {
    if (r === remote) return;
    remote = r;
    if (dialog.open) render();
  });
}

Hooks.once("init", () => {
  game.settings.register(ID, "recent", { scope: "client", config: false, type: Array, default: [] });
  game.keybindings.register(ID, "open", {
    name: "Open search palette",
    editable: [{ key: "KeyK", modifiers: ["Control"] }], // на Mac Control = Cmd
    onDown: () => { if (dialog) toggle(); return true; },
  });
});

Hooks.once("ready", () => {
  dialog = document.createElement("dialog");
  dialog.id = "lab-palette";
  dialog.innerHTML = `<input type="text" placeholder="Search…" spellcheck="false" autocomplete="off"><ul></ul>`;
  document.body.append(dialog);
  [input, list] = dialog.children;

  input.addEventListener("input", render);
  input.addEventListener("keydown", ev => {
    ev.stopPropagation(); // клавиши палитры не доходят до Foundry
    if (ev.code === "KeyK" && (ev.ctrlKey || ev.metaKey)) { // Foundry не видит горячих клавиш в поле ввода
      ev.preventDefault();
      dialog.close();
    } else if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
      ev.preventDefault();
      move(ev.key === "ArrowDown" ? 1 : -1);
    } else if (ev.key === "Enter" && results[sel]) {
      ev.preventDefault();
      run(results[sel].e, ev);
    }
  });
  // Кнопки (Attack, Damage, ▼ ▲) окно не закрывают: можно атаку, затем урон
  list.addEventListener("click", async ev => {
    if (ev.target.closest("[data-clear]")) {
      await game.settings.set(ID, "recent", []);
      render();
      return input.focus();
    }
    const li = ev.target.closest("li[data-i]");
    if (!li) return;
    const { e } = results[li.dataset.i], b = ev.target.closest("button");
    if (!b) return run(e, ev);
    remember(e.id);
    e.buttons[b.dataset.b][1](modeOf(ev));
    input.focus();
  });
  dialog.addEventListener("click", ev => ev.target === dialog && dialog.close()); // клик по фону
});
