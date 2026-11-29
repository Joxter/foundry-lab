import assert from "node:assert/strict";
import { fuzzy, typos, match, variants, plain } from "./search.js";

const rec = (name, sub = "", text = "") => ({ lname: name, lsub: sub, ltext: text });
const s = (q, name) => fuzzy(q, name)?.score ?? 0;

// подстрока: точное > начало > начало слова > середина > буквы по порядку
assert.ok(s("fireball", "fireball") > s("fire", "fireball"));
assert.ok(s("fire", "fire bolt") > s("bolt", "fire bolt"));
assert.ok(s("bolt", "fire bolt") > s("ire", "fire bolt"));
assert.ok(s("ire", "fire bolt") > s("fb", "fire bolt"));
assert.deepEqual(fuzzy("fb", "fire bolt").hits, [[0, 1], [5, 6]]);
assert.deepEqual(fuzzy("mis", "magic missile").hits, [[6, 9]]);
assert.equal(fuzzy("xyz", "fire bolt"), null);
// начала слов ценнее разбросанных букв
assert.ok(s("cw", "cure wounds") > s("cw", "cloak of wonder"));

// подпись и описание — ниже названия
assert.equal(match(rec("fireball", "3rd level · evocation"), "evocation").score, 0.3);
assert.equal(match(rec("shield", "", "you gain +5 to ac"), "gain ac").snip, "gain");
assert.equal(match(rec("shield", "", "ac"), "ac"), null); // описание только с 3 букв
assert.ok(match(rec("fire bolt"), "fire").score > match(rec("x", "", "fire"), "fire").score);

// опечатки: перестановка, лишняя, заменённая, пропущенная буква; сравнение с куском названия
assert.equal(typos("atheltics", "athletics", 1), 1);
assert.equal(typos("fireeball", "fireball", 1), 1);
assert.equal(typos("firebsll", "fireball", 1), 1);
assert.equal(typos("misile", "magic missile", 1), 1);
assert.equal(typos("fierbsll", "fireball", 1), null); // 2 правки при допуске 1
assert.equal(typos("fierball", "fireball", 2), 1);
assert.equal(match(rec("athletics"), "atheltics").score, 0.25);
assert.equal(match(rec("fireball"), "fierbsll").score, 0.18);
assert.ok(match(rec("athletics"), "athleitcs").score > match(rec("x", "", "athletics"), "athletics").score);
assert.equal(match(rec("bolt"), "zzzz"), null);

assert.deepEqual(variants("ашкуифдд"), ["ашкуифдд", "fireball"]);
assert.deepEqual(variants("fire"), ["fire"]);

assert.equal(plain('<p>Hit: @UUID[Compendium.x.y]{Prone} and &Reference[grappled] [[/damage 2d6 fire]] [[1d4]]&nbsp;ok</p>'),
  "Hit: Prone and grappled 2d6 fire 1d4 ok");
assert.equal(plain("<p>see @UUID[Compendium.a.b] here</p>"), "see here");

console.log("ok");
