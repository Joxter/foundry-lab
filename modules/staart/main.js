import { match, variants, plain } from "./search.js";

// id — от старой панели бросков: у мастера модуль установлен по её manifest URL, так приходят обновления
const ID = "lab-staart";

// CSS ядро перезагружает само, на JS — перезагружаем страницу.
Hooks.on("hotReload", ({ packageId, extension }) => {
  if (packageId === ID && extension === "js") location.reload();
});

const esc = foundry.utils.escapeHTML;
const L = (s) => (s ? game.i18n.localize(s) : "");
const fmt = (n) => (n >= 0 ? "+" : "−") + Math.abs(n);
const adv = (m) =>
  m > 0 ? { advantage: true } : m < 0 ? { disadvantage: true } : {};
// Shift — преимущество, Ctrl/Cmd — помеха (как в Foundry и staart)
const modeOf = (ev) => (ev.shiftKey ? 1 : ev.ctrlKey || ev.metaKey ? -1 : 0);
const NO_DIALOG = { configure: false };
const LIMIT = 50,
  RECENT = 20,
  RECENT_BONUS = 0.2;

// Добавка к баллу совпадения по источнику. Точное имя из компендиума (≈1.1) обгоняет слабое совпадение
// у себя (0.2…0.5 + 0.6), но любое хорошее совпадение у себя выше компендиума. Таблица — notes/dicecast.md.
const TIER = { own: 0.6, world: 0.3, pack: 0.1, bestiary: 0 };

// Компендиумы, которые только засоряют выдачу; при правилах 2024 — ещё и паки SRD 5.1
const SKIP = new Set([
  "dnd5e.monsterfeatures",
  "dnd5e.monsterfeatures24",
  "dnd5e.tradegoods",
]);
const legacy = (p) =>
  p.metadata.flags?.dnd5e?.sourceBook === "SRD 5.1" ||
  p.collection === "dnd5e.rules";

const CR = { 0.125: "1/8", 0.25: "1/4", 0.5: "1/2" };
const itemHint = (d) =>
  d.type === "spell"
    ? `${L(CONFIG.DND5E.spellLevels[d.system?.level])}, ${L(CONFIG.DND5E.spellSchools[d.system?.school]?.label)}`
    : L(CONFIG.Item.typeLabels[d.type]);
const actorHint = (d) => {
  const cr = d.system?.details?.cr,
    type = L(CONFIG.DND5E.creatureTypes[d.system?.details?.type?.value]?.label);
  return cr != null
    ? `CR ${CR[cr] ?? cr}${type ? `, ${type}` : ""}`
    : L(CONFIG.Actor.typeLabels[d.type]);
};

async function openUuid(uuid) {
  const doc = await fromUuid(uuid);
  if (doc instanceof JournalEntryPage)
    return doc.parent.sheet.render({ force: true, pageId: doc.id });
  doc?.sheet.render(true);
}

// --- записи ---
// { id, name, img, hint, tier, html, source?, actions: [[подпись, fn(mode), keep?]] }
// actions — кнопки строки, первая — основное действие. keep — палитра не закрывается (Attack, потом Damage).
// prep добавляет поля для поиска; html (описание) превращается в text.

function prep(e) {
  e.text = plain(e.html);
  delete e.html;
  e.lname = e.name.toLowerCase();
  e.lsub = (e.hint ?? "").toLowerCase();
  e.ltext = e.text.toLowerCase();
  return e;
}

const info = (uuid) => ["Info", () => openUuid(uuid)];
// key — тип и название: по нему свой предмет прячет такой же из мира и компендиумов
const docEntry = (d, tier, hint, html) => ({
  id: d.uuid,
  key: `${d.type}:${d.name.toLowerCase()}`,
  name: d.name,
  img: d.img,
  hint,
  tier,
  html,
  actions: [info(d.uuid)],
});
const pageEntry = (p, tier, hint) => ({
  id: p.uuid,
  name: p.name,
  img: "icons/svg/book.svg",
  hint,
  tier,
  html: p.text?.content,
  actions: [info(p.uuid)],
});

// Sneak Attack: оружие finesse или дальнобойное
const canSneak = (item) =>
  item.system.properties.has("fin") || item.system.attackType === "ranged";

// Кнопки атаки оружием: Attack, Damage, Crit. dice — добавочные кости (Sneak Attack) тем же типом урона,
// отдельным броском в том же сообщении; after — активность после урона (Cunning Strike: карточка со спасом цели).
// Attack оставляет палитру открытой и выбирает следующую кнопку: Damage, на натуральной 20 — Crit.
function strike(item, atk, dice, after) {
  const hit = async (crit) => {
    const type = [...item.system.damage.base.types][0];
    const rolls = dice
      ? [{ parts: [dice], data: atk.getRollData(), options: { type, types: [type] } }] // data обязательно, см. staart
      : [];
    await atk.rollDamage({ isCritical: crit, rolls }, NO_DIALOG);
    await after?.use({}, NO_DIALOG);
  };
  return [
    [
      "Attack",
      async (m) =>
        (await atk.rollAttack(adv(m), NO_DIALOG))?.[0]?.isCritical
          ? "Crit"
          : "Damage",
      true,
    ],
    ["Damage", () => hit(false)],
    ["Crit", () => hit(true)],
  ];
}

// Свой персонаж: броски d20, затем все предметы (инвентарь, умения, спелы)
function ownEntries(actor) {
  if (!actor?.system?.abilities) return [];
  const s = actor.system,
    out = [];
  const d20 = (id, name, hint, img, roll, ref) =>
    out.push({
      id,
      name,
      hint,
      img,
      tier: TIER.own,
      source: ref,
      actions: [
        ["Roll", roll],
        ["Adv", () => roll(1)],
        ["Dis", () => roll(-1)],
        ...(ref ? [info(ref)] : []),
      ],
    });

  for (const [k, sk] of Object.entries(s.skills ?? {})) {
    const c = CONFIG.DND5E.skills[k];
    d20(
      `skill:${k}`,
      L(c?.label) || k,
      `Skill, ${sk.ability?.toUpperCase()} ${fmt(sk.total)}`,
      c?.icon,
      (m) => actor.rollSkill({ skill: k, ...adv(m) }, NO_DIALOG),
      c?.reference,
    );
  }
  for (const [k, a] of Object.entries(s.abilities)) {
    const c = CONFIG.DND5E.abilities[k],
      name = L(c?.label) || k;
    d20(
      `check:${k}`,
      `${name} (check)`,
      `Check, ${k.toUpperCase()} ${fmt(a.mod)}`,
      c?.icon,
      (m) => actor.rollAbilityCheck({ ability: k, ...adv(m) }, NO_DIALOG),
      c?.reference,
    );
    d20(
      `save:${k}`,
      `${name} (save)`,
      `Save, ${k.toUpperCase()} ${fmt(a.save.value)}`,
      c?.icon,
      (m) => actor.rollSavingThrow({ ability: k, ...adv(m) }, NO_DIALOG),
      c?.reference,
    );
  }
  d20("other:init", "Initiative", "Roll", "icons/svg/d20.svg", (m) =>
    actor.rollInitiativeDialog(adv(m), NO_DIALOG),
  );
  d20("other:conc", "Concentration", "Roll", "icons/svg/d20.svg", (m) =>
    actor.rollConcentration(adv(m), NO_DIALOG),
  );
  d20("other:death", "Death save", "Roll", "icons/svg/d20.svg", (m) =>
    actor.rollDeathSave(adv(m), NO_DIALOG),
  );
  out.push({
    id: "other:hitdie",
    name: "Hit die",
    hint: "Roll",
    img: "icons/svg/d20.svg",
    tier: TIER.own,
    actions: [["Roll", () => actor.rollHitDie({}, NO_DIALOG)]],
  });

  // Своя строка-вариант предмета: оружие + Sneak Attack, активность умения
  const own = (id, name, hint, item, actions) =>
    out.push({ id, name, hint, img: item.img, tier: TIER.own, actions });
  // Кости Sneak Attack и умение Cunning Strike (плут 5+), если есть
  const sneak = s.scale?.rogue?.["sneak-attack"];
  const cunning = actor.itemTypes.feat.find(
    (i) => i.system.identifier === "cunning-strike",
  );

  // Спел, выданный умением (Mage Hand от Legerdemain), лежит рядом с обычной копией. Оставляем выданную,
  // обычную прячем — как в staart.
  const cachedFor = (i) => !!i.getFlag("dnd5e", "cachedFor");
  const cachedIds = new Set(
    actor.items.filter(cachedFor).map((i) => i.system.identifier),
  );
  for (const item of actor.items) {
    if (
      item.type === "spell" &&
      !cachedFor(item) &&
      cachedIds.has(item.system.identifier)
    )
      continue;
    const acts = item.system.activities;
    const atk = acts?.getByType("attack")[0];
    const dmg = atk ?? acts?.find((a) => a.damage?.parts?.length);
    const sheet = ["Info", () => item.sheet.render(true)];
    let actions = [];
    if (item.type === "weapon" && atk) {
      // Оружие: Use = та же атака, но с диалогом, поэтому вместо неё Crit
      actions = strike(item, atk);
      if (sneak && canSneak(item)) {
        const dice = `${sneak.number}d${sneak.faces}`;
        own(`${item.uuid}#sneak`, `${item.name} + Sneak Attack`, `Sneak Attack ${dice}`, item, strike(item, atk, dice));
        // Cunning Strike стоит кость Sneak Attack; эффект — активность с тем же именем на умении
        for (const name of cunning ? ["Poison", "Trip", "Withdraw"] : []) {
          const effect = cunning.system.activities.find((a) => a.name === name);
          const less = `${sneak.number - 1}d${sneak.faces}`;
          if (effect)
            own(`${item.uuid}#sneak-${name}`, `${item.name} + Sneak Attack + ${name}`, `Sneak Attack ${less}, Cunning Strike`, item, strike(item, atk, less, effect));
        }
      }
    } else {
      if (acts?.size)
        actions.push([item.type === "spell" ? "Cast" : "Use", () => item.use()]);
      if (atk)
        actions.push([
          "Attack",
          async (m) => (await atk.rollAttack(adv(m), NO_DIALOG)) && "Damage",
          true,
        ]);
      if (dmg) actions.push(["Damage", () => dmg.rollDamage({}, NO_DIALOG)]);
    }
    actions.push(sheet);
    // Несколько активностей (Cunning Action: Dash, Disengage, Hide) — у каждой своя строка: «Hide (Cunning Action)»
    if (item.type !== "spell" && acts?.size > 1)
      for (const a of acts)
        own(`${item.uuid}#${a.id}`, `${a.name} (${item.name})`, L(CONFIG.DND5E.activityActivationTypes[a.activation?.type]?.label), item, [
          ["Use", () => a.use()],
          sheet,
        ]);
    out.push({
      ...docEntry(
        item,
        TIER.own,
        itemHint(item),
        item.system.description?.value,
      ),
      actions,
      source: item._stats?.compendiumSource,
    });
  }
  return out;
}

// Мир: то, что этот пользователь видит в боковой панели
function worldEntries() {
  const out = [];
  for (const d of game.items)
    if (d.visible)
      out.push(
        docEntry(d, TIER.world, itemHint(d), d.system.description?.value),
      );
  for (const d of game.actors)
    if (d.visible)
      out.push(
        docEntry(
          d,
          TIER.world,
          actorHint(d),
          d.system.details?.biography?.value,
        ),
      );
  for (const j of game.journal) {
    if (!j.visible) continue;
    for (const p of j.pages)
      if (p.testUserPermission(game.user, "OBSERVER"))
        out.push(pageEntry(p, TIER.world, j.name));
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
      case "Item":
        return (
          await pack.getIndex({
            fields: [
              "system.description.value",
              "system.level",
              "system.school",
            ],
          })
        ).map((d) =>
          docEntry(
            d,
            TIER.pack,
            `${itemHint(d)} (${label})`,
            d.system?.description?.value,
          ),
        );
      case "Actor":
        return (
          await pack.getIndex({
            fields: [
              "system.details.cr",
              "system.details.type.value",
              "system.details.biography.value",
            ],
          })
        ).map((d) =>
          docEntry(
            d,
            TIER.bestiary,
            `${actorHint(d)} (${label})`,
            d.system?.details?.biography?.value,
          ),
        );
      case "JournalEntry":
        return (await pack.getDocuments()).flatMap((j) =>
          j.pages.map((p) => pageEntry(p, TIER.pack, `${j.name} (${label})`)),
        );
    }
  } catch (err) {
    console.warn(`${ID} | ${pack.collection}`, err);
  }
  return [];
}

let packsLoading = null;
const loadPacks = () =>
  (packsLoading ??= Promise.all(
    game.packs
      .filter(
        (p) =>
          p.visible &&
          !SKIP.has(p.collection) &&
          !(dnd5e.settings.rulesVersion === "modern" && legacy(p)),
      )
      .map(loadPack),
  ).then((all) => all.flat().map(prep)));

// --- кеш ---
// Свои и мировые записи пересобираются при следующем открытии, если что-то поменялось или сменился персонаж.
// Пока окно открыто, ищем по старым: хуки в бою срабатывают постоянно.

// covered — что уже есть у персонажа: откуда взяты свои записи (страница правил навыка, спел в компендиуме)
// и тип+название своих предметов (ссылки на источник может не быть или она ведёт в другой пак).
// Такие записи мира и компендиумов не показываем: своя открывает то же кнопкой Info.
let local = [],
  stale = true,
  localActor = null,
  remote = [],
  covered = new Set();
// Кого можно выбрать в статусе: мастеру — персонажи игроков, игроку — свои
const choices = () =>
  game.actors.filter(
    (a) =>
      a.type === "character" &&
      (game.user.isGM ? a.hasPlayerOwner : a.isOwner),
  );
// uuid персонажа, выбранного в статусе. Выделили токен — выбор сброшен: побеждает последнее явное действие.
let picked = null;
Hooks.on("controlToken", (t, on) => {
  if (on) picked = null;
  if (dialog?.open) {
    refreshLocal();
    renderStatus();
  }
});
// Выбранный в статусе → выбранный токен → назначенный персонаж → единственный свой (не у мастера: ему принадлежат все)
const actorNow = () => {
  const own = game.user.isGM ? [] : choices();
  return (
    (picked && fromUuidSync(picked)) ||
    canvas?.tokens?.controlled?.[0]?.actor ||
    game.user.character ||
    (own.length === 1 ? own[0] : null)
  );
};
function refreshLocal() {
  const actor = actorNow();
  if (!stale && actor === localActor) return;
  stale = false;
  localActor = actor;
  local = [...ownEntries(actor), ...worldEntries()].map(prep);
  const own = local.filter((e) => e.tier === TIER.own);
  covered = new Set(
    [...own.map((e) => e.source), ...own.map((e) => e.key)].filter(Boolean),
  );
}
// Статус дешёвый — его перерисовываем сразу, если окно открыто (HP после урона, ячейка после Cast)
for (const doc of [
  "Actor",
  "Item",
  "ActiveEffect",
  "JournalEntry",
  "JournalEntryPage",
]) {
  for (const op of ["create", "update", "delete"])
    Hooks.on(op + doc, () => {
      stale = true;
      if (dialog?.open) renderStatus();
    });
}

// История — по актёру (мастер за Bob видит историю Bob), без персонажа — по пользователю.
// ponytail: client-настройка, только в этом браузере; общая для устройств — флаг актёра, но это запись на сервер на каждый выбор.
const whose = () => localActor?.uuid ?? game.user.id;
const recent = () => game.settings.get(ID, "history")[whose()] ?? [];
const saveRecent = (ids) =>
  game.settings.set(ID, "history", {
    ...game.settings.get(ID, "history"),
    [whose()]: ids,
  });
const forget = (id) => saveRecent(recent().filter((x) => x !== id));
const remember = (id) =>
  saveRecent([id, ...recent().filter((x) => x !== id)].slice(0, RECENT));

function search(raw) {
  const q = raw.trim().toLowerCase();
  const all = local
    .concat(remote)
    .filter(
      (e) => e.tier === TIER.own || !(covered.has(e.id) || covered.has(e.key)),
    );
  if (!q)
    return recent()
      .map((id) => all.find((e) => e.id === id))
      .filter(Boolean)
      .map((e) => ({ e }));
  const qs = variants(q),
    rec = new Set(recent()),
    res = [];
  for (const e of all) {
    let m = null;
    for (const v of qs) {
      const x = match(e, v);
      if (x && (!m || x.score > m.score)) m = x;
    }
    if (m)
      res.push({
        e,
        m,
        s: m.score + e.tier + (rec.has(e.id) ? RECENT_BONUS : 0),
      });
  }
  return res.sort((a, b) => b.s - a.s).slice(0, LIMIT);
}

// --- окно ---

const mark = (s, hits = []) => {
  let out = "",
    k = 0;
  for (const [a, b] of hits) {
    out += esc(s.slice(k, a)) + `<mark>${esc(s.slice(a, b))}</mark>`;
    k = b;
  }
  return out + esc(s.slice(k));
};
// Кусок описания вокруг найденного слова — видно, почему запись в выдаче
const snippet = (e, w) => {
  const i = e.ltext.indexOf(w),
    a = Math.max(0, i - 40);
  return (
    (a ? "…" : "") + mark(e.text.slice(a, i + 80), [[i - a, i - a + w.length]])
  );
};

let dialog,
  status,
  input,
  list,
  clearLink,
  results = [],
  sel = 0,
  act = 0; // выбранная строка и кнопка в ней

// Сменить персонажа из статуса: свои записи пересобираются, история — уже его
function pick(uuid) {
  picked = uuid;
  refreshLocal();
  renderStatus();
  render();
  input.focus();
}

const member = (x) => {
  const hp = x.system.attributes?.hp,
    pct = hp?.max ? Math.round((100 * Math.max(0, hp.value)) / hp.max) : 0;
  const tip = [
    x.name,
    hp?.max ? `HP ${hp.value}/${hp.max}` : "",
    ...x.appliedEffects.filter((e) => e.statuses.size).map((e) => e.name),
  ]
    .filter(Boolean)
    .join(", ");
  return `<button class="member" data-pick="${x.uuid}" title="${esc(tip)}"><img src="${esc(x.img)}"><span style="--p:${pct}%"></span></button>`;
};

// Статус над поиском: кто (у мастера и у игрока с несколькими персонажами — выпадающий список), класс и уровень,
// HP, AC, ячейки, оружие, состояния, эффекты. Игроку без персонажа — подсказка, где его взять.
function renderStatus() {
  const a = localActor,
    s = a?.system,
    list = choices();
  if (a && !list.includes(a)) list.unshift(a); // токен монстра или чужой персонаж
  const who =
    game.user.isGM || list.length > 1
      ? `<select>${list
          .map(
            (x) =>
              `<option value="${x.uuid}"${x === a ? " selected" : ""}>${esc(x.name)}</option>`,
          )
          .join("")}</select>`
      : `<b>${esc(a?.name ?? "")}</b>`;
  // Крестик — снять выбор: снова выделенный токен или свой персонаж, у мастера без токена — никто
  const unpick =
    picked && a
      ? `<button class="x" title="Clear"><i class="fa-solid fa-xmark"></i></button>`
      : "";
  // Никто не выбран: партия — портреты с полоской HP, имя, HP и состояния в подсказке, клик — выбрать.
  // Игроку без единого персонажа — подсказка, где его назначить.
  if (!a) {
    status.innerHTML = list.length
      ? `<div class="party">${list.map(member).join("")}</div>`
      : `<div class="who"><small>Select a token or assign a character in User Configuration</small></div>`;
    return;
  }
  const classes = Object.values(a.classes ?? {})
    .map((c) => `${c.name} ${c.system.levels}`)
    .join(", ");
  const hp = s.attributes?.hp,
    ac = s.attributes?.ac?.value;
  const slots = Object.entries(s.spells ?? {})
    .filter(([, v]) => v.max > 0)
    .map(
      ([k, v]) =>
        `<span class="slot" title="${k === "pact" ? "Pact slots" : `Level ${k.slice(5)} slots`}"><b>${k === "pact" ? "P" : k.slice(5)}</b>${"●".repeat(Math.max(0, v.value))}${"○".repeat(Math.max(0, v.max - v.value))}</span>`,
    )
    .join("");
  // Маленькие иконки с подсказкой: оружие в руках, состояния (ослеплён, отравлен, концентрация), прочие эффекты (бафы)
  // open — по клику открыть лист документа
  const icons = (docs, open) =>
    docs.length
      ? `<span class="icons">${docs.map((d) => `<img src="${esc(d.img)}" title="${esc(d.name)}"${open ? ` class="open" data-uuid="${d.uuid}"` : ""}>`).join("")}</span>`
      : "";
  // В V14 temporaryEffects — только с длительностью, а состояния из HUD токена обычно без неё.
  // Постоянные эффекты предметов (доспех, черты) не показываем.
  const fx = a.appliedEffects.filter((e) => e.statuses.size || e.isTemporary);
  status.innerHTML = `<img src="${esc(a.img)}" class="open" data-uuid="${a.uuid}" title="Open sheet">
    <div class="who"><span>${who}${unpick}</span><small>${esc(classes || actorHint(a))}</small></div>
    <div class="stats">
      ${hp?.max ? `<span class="hp" style="--p:${Math.round((100 * Math.max(0, hp.value)) / hp.max)}%">HP ${hp.value}/${hp.max}${hp.temp ? ` +${hp.temp}` : ""}</span>` : ""}
      ${ac != null ? `<span>AC ${ac}</span>` : ""}
      ${slots}
      ${icons(
        a.itemTypes.weapon.filter((w) => w.system.equipped),
        true,
      )}
      ${icons(fx.filter((e) => e.statuses.size))}
      ${icons(fx.filter((e) => !e.statuses.size))}
    </div>`;
}

function render() {
  const q = input.value.trim();
  results = search(q);
  sel = act = 0;
  const rec = new Set(recent());
  clearLink.hidden = !rec.size;
  clearLink.parentElement.hidden = !results.length && !pinned(); // футер — когда есть строки; у закреплённого всегда (там Pin)
  list.innerHTML =
    results
      .map(
        ({ e, m }, i) => `<li data-i="${i}"${i ? "" : ' class="sel"'}>
    ${e.icon ? `<i class="${esc(e.icon)}"></i>` : `<img src="${esc(e.img ?? "icons/svg/book.svg")}" loading="lazy">`}
    <div class="name">${mark(e.name, m?.hits)}${m?.snip ? `<small>${snippet(e, m.snip)}</small>` : ""}</div>
    <span class="hint">${esc(e.hint ?? "")}</span>
    ${e.actions.map(([label], b) => `<button tabindex="-1" data-b="${b}"${i || b ? "" : ' class="on"'}>${label}</button>`).join("")}
    <button tabindex="-1" class="forget"${rec.has(e.id) ? "" : " disabled"} title="Remove from history"><i class="fa-solid fa-xmark"></i></button>
  </li>`,
      )
      .join("") || (q ? `<li class="note">Nothing found</li>` : "");
}

// Подсветка выбранной строки и кнопки в ней
function paint(on) {
  const row = list.querySelector(`li[data-i="${sel}"]`);
  row.classList.toggle("sel", on);
  row.querySelectorAll("button[data-b]")[act].classList.toggle("on", on);
  if (on) row.scrollIntoView({ block: "nearest" });
}

// ↑↓ — строка, Tab / Shift+Tab — кнопка в строке; то и другое по кругу. Новая строка — снова первая кнопка.
function move(dRow, dAct) {
  if (!results.length) return;
  paint(false);
  if (dRow) {
    sel = (sel + dRow + results.length) % results.length;
    act = 0;
  }
  const n = results[sel].e.actions.length;
  act = (act + dAct + n) % n;
  paint(true);
}

// Enter или клик по кнопке. Shift — с преимуществом, Ctrl/Cmd — с помехой (для Roll и Attack).
// keep-действие может вернуть подпись следующей кнопки — её и выбираем (Attack → Damage или Crit).
async function run(e, i, ev) {
  const [, fn, keep] = e.actions[i];
  remember(e.id);
  if (keep) input.focus();
  else done();
  const next = await fn(modeOf(ev));
  const row = results.findIndex((r) => r.e === e),
    b = e.actions.findIndex(([label]) => label === next);
  if (!keep || !dialog.open || row < 0 || b < 0) return;
  paint(false);
  sel = row;
  act = b;
  paint(true);
}

// Закреплённое окно (Pin): не модальное, не закрывается; поиск и статус видны всегда,
// выдача — только пока поле в фокусе (CSS :focus-within).
const pinned = () => game.settings.get(ID, "pinned");

// Свежие записи, статус и выдача: при открытии, у закреплённого — при каждом фокусе поиска
function refresh() {
  refreshLocal();
  renderStatus();
  render();
  loadPacks().then((r) => {
    if (r === remote) return;
    remote = r;
    if (dialog.open) render();
  });
}

// Хоткей и кнопка слева. Закреплённое не закрываем — только переходим к поиску.
function toggle() {
  if (pinned()) return input.focus();
  if (dialog.open) return dialog.close();
  dialog.showModal();
  refresh();
}

// Действие выполнено: обычное окно закрывается, закреплённое сворачивается до поиска и статуса
function done() {
  if (!pinned()) return dialog.close();
  input.value = "";
  input.blur();
}

// Закреплённое — в одной стопке с окнами Foundry: клик или фокус выводит его вперёд, клик по листу — лист.
// Обычному не нужно: модальное и так выше всей страницы.
// ponytail: _maxZ в Foundry внутренний, публичного счётчика нет; сломается — вернуть z-index в CSS.
function front() {
  if (!pinned()) return;
  dialog.style.zIndex = ++foundry.applications.api.ApplicationV2._maxZ;
  ui.activeWindow = null; // иначе последний активный лист считает себя передним и по клику не поднимется
}

// Место окна — левый верхний угол; за край экрана не пускает CSS (и после изменения размера окна браузера)
function place({ x, y }) {
  dialog.style.setProperty("--x", `${x}px`);
  dialog.style.setProperty("--y", `${y}px`);
  dialog.classList.add("moved");
}

// Перетаскивание за точки в углу. Запоминаем то место, где окно оказалось на самом деле, с учётом краёв.
function draggable(grip) {
  let dx, dy;
  grip.addEventListener("mousedown", (ev) => ev.preventDefault()); // не забирать фокус у поиска
  grip.addEventListener("pointerdown", (ev) => {
    if (ev.button) return;
    const r = dialog.getBoundingClientRect();
    dx = ev.clientX - r.left;
    dy = ev.clientY - r.top;
    grip.setPointerCapture(ev.pointerId);
  });
  grip.addEventListener("pointermove", (ev) => {
    if (grip.hasPointerCapture(ev.pointerId))
      place({ x: ev.clientX - dx, y: ev.clientY - dy });
  });
  grip.addEventListener("lostpointercapture", () => {
    if (!dialog.open || !dialog.classList.contains("moved")) return; // закрыто на ходу или просто клик
    const { left: x, top: y } = dialog.getBoundingClientRect();
    place({ x, y });
    game.settings.set(ID, "position", { x, y });
  });
}

async function setPin(on) {
  await game.settings.set(ID, "pinned", on);
  dialog.close(); // модальность меняется только переоткрытием
  input.value = ""; // событие close очистит поле позже, уже после новой выдачи
  dialog.classList.toggle("pinned", on);
  if (on) dialog.show();
  else dialog.showModal();
  input.focus();
  refresh();
}

Hooks.once("init", () => {
  game.settings.register(ID, "history", {
    scope: "client",
    config: false,
    type: Object,
    default: {},
  });
  game.settings.register(ID, "pinned", {
    scope: "client",
    config: false,
    type: Boolean,
    default: false,
  });
  // {x, y}; пусто — по центру сверху, пока окно не двигали
  game.settings.register(ID, "position", {
    scope: "client",
    config: false,
    type: Object,
    default: {},
  });
  game.keybindings.register(ID, "open", {
    name: "Open DiceCast",
    editable: [{ key: "KeyK", modifiers: ["Control"] }], // на Mac Control = Cmd
    // Не у нас — клавиша свободна для других
    onDown: () => !!dialog && (toggle(), true),
  });
});

// Модуль стоит у всего стола (его включает мастер), а работает пока только у одного игрока —
// владельца плута 6+ уровня (персонаж переименовывается, поэтому не по имени). Мастеру — нет: ему принадлежат все.
// В тестовом мире — всегда. ponytail: опознание по классу; второй такой плут за столом — тоже получит, тогда список user id.
const TEST_WORLD = "test-dnd-5e";
let on;
const enabled = () =>
  (on ??=
    game.world.id === TEST_WORLD ||
    (!game.user.isGM &&
      game.actors.some(
        (a) =>
          a.type === "character" &&
          a.isOwner &&
          a.classes?.rogue?.system.levels >= 6,
      )));

// Кнопка в левой колонке (слои сцены) — открыть палитру мышью. Не через getSceneControlButtons: там пункт = слой,
// клик по нему переключил бы инструменты. Колонка перерисовывается целиком — добавляем после каждой отрисовки.
// ponytail: иконка-заглушка, своя — когда будет
Hooks.on("renderSceneControls", (app, el) => {
  const menu = el.querySelector("#scene-controls-layers");
  if (!enabled() || !menu || menu.querySelector(`.${ID}`)) return;
  const li = document.createElement("li");
  li.innerHTML = `<button type="button" class="control ui-control icon fa-solid fa-dice-d20 ${ID}" data-tooltip="DiceCast" aria-label="DiceCast"></button>`;
  li.firstChild.addEventListener("click", () => dialog && toggle());
  menu.append(li);
});

Hooks.once("ready", () => {
  if (!enabled()) return; // у остальных — ни окна, ни кнопки, ни хоткея
  dialog = document.createElement("dialog");
  dialog.id = "dicecast";
  dialog.innerHTML = `<div class="top"><header></header><i class="grip fa-solid fa-grip-dots-vertical" title="Move"></i></div>
    <input type="text" autofocus placeholder="Roll, cast or attack: skills, saves, spells, weapons" spellcheck="false" autocomplete="off">
    <ul></ul>
    <footer><label class="pin"><input type="checkbox" tabindex="-1"> Pin</label><button class="link" tabindex="-1">Clear history</button><span>Tab — next action</span></footer>`;
  document.body.append(dialog);
  draggable(dialog.querySelector(".grip"));
  const position = game.settings.get(ID, "position");
  if ("x" in position) place(position);
  [, input, list] = dialog.children;
  status = dialog.querySelector("header");
  const pin = dialog.querySelector(".pin input");
  // Закреплено с прошлого раза — показываем сразу, но без фокуса (до подписки на focus: не грузить компендиумы при входе)
  if (pinned()) {
    pin.checked = true;
    dialog.classList.add("pinned");
    refreshLocal();
    renderStatus();
    dialog.show();
    input.blur();
  }
  pin.addEventListener("change", () => setPin(pin.checked));
  dialog.addEventListener("pointerdown", front);
  dialog.addEventListener("focusin", front); // Cmd+K и кнопка слева
  input.addEventListener("focus", () => pinned() && refresh());
  // Клик по выдаче и футеру не забирает фокус у поиска — иначе закреплённое окно свернётся раньше клика
  for (const el of [list, dialog.querySelector("footer")])
    el.addEventListener("mousedown", (ev) => ev.preventDefault());
  status.addEventListener("change", (ev) => {
    pick(ev.target.value || null);
  });
  status.addEventListener("click", (ev) => {
    if (ev.target.closest(".x")) pick(null);
    const member = ev.target.closest("[data-pick]");
    if (member) pick(member.dataset.pick);
    const uuid = ev.target.closest(".open")?.dataset.uuid;
    if (uuid) {
      done(); // иначе лист откроется под модальным окном
      fromUuidSync(uuid)?.sheet.render(true);
    }
  });
  clearLink = dialog.querySelector("footer .link");
  clearLink.addEventListener("click", async () => {
    await saveRecent([]);
    render();
    input.focus();
  });

  input.addEventListener("input", render);
  input.addEventListener("keydown", (ev) => {
    ev.stopPropagation(); // клавиши палитры не доходят до Foundry
    if (ev.code === "KeyK" && (ev.ctrlKey || ev.metaKey)) {
      // Foundry не видит горячих клавиш в поле ввода
      ev.preventDefault();
      if (pinned()) input.blur();
      else dialog.close();
    } else if (ev.key === "Escape" && pinned()) {
      input.blur(); // у не модального окна Esc сам ничего не делает
    } else if (
      (ev.key === "ArrowLeft" || ev.key === "ArrowRight") &&
      !input.value
    ) {
      // поле пустое — курсор двигать некуда, стрелки ходят по кнопкам
      ev.preventDefault();
      move(0, ev.key === "ArrowRight" ? 1 : -1);
    } else if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
      ev.preventDefault();
      move(ev.key === "ArrowDown" ? 1 : -1, 0);
    } else if (ev.key === "Tab") {
      ev.preventDefault();
      move(0, ev.shiftKey ? -1 : 1);
    } else if (ev.key === "Enter" && results[sel]) {
      ev.preventDefault();
      run(results[sel].e, act, ev);
    }
  });
  list.addEventListener("click", (ev) => {
    const li = ev.target.closest("li[data-i]");
    if (!li) return;
    // крестик — убрать из истории (только мышью: Tab ходит по кнопкам действий)
    if (ev.target.closest(".forget"))
      return forget(results[li.dataset.i].e.id).then(() => {
        render();
        input.focus();
      });
    const b = ev.target.closest("button[data-b]");
    run(results[li.dataset.i].e, b ? Number(b.dataset.b) : 0, ev); // клик по строке — первая кнопка
  });
  dialog.addEventListener(
    "click",
    (ev) => ev.target === dialog && !pinned() && dialog.close(),
  ); // клик по фону
  dialog.addEventListener("close", () => {
    input.value = "";
  }); // Esc, Cmd+K, фон, выбор действия
});
