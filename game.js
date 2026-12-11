/* ============================================================
 * 水果老虎机 · Fruit Slot Machine
 * 纯原生 JS 单文件游戏逻辑（无依赖，双击 index.html 即可玩）
 * ============================================================ */
"use strict";

/* ---------- 符号与赔率 ---------- */
const SYMBOLS = [
  { id: "cherry",  ch: "🍒", name: "樱桃",  weight: 30, mult: 5  },
  { id: "lemon",   ch: "🍋", name: "柠檬",  weight: 26, mult: 8  },
  { id: "orange",  ch: "🍊", name: "橙子",  weight: 22, mult: 12 },
  { id: "grape",   ch: "🍇", name: "葡萄",  weight: 16, mult: 18 },
  { id: "melon",   ch: "🍉", name: "西瓜",  weight: 10, mult: 30 },
  { id: "bell",    ch: "🔔", name: "铃铛",  weight: 6,  mult: 60 },
  { id: "star",    ch: "⭐", name: "百搭星", weight: 3, mult: 150 }, // 百搭 + 大奖
];
const TOTAL_W = SYMBOLS.reduce((s, x) => s + x.weight, 0);
const WILD = "star";
const LINES = [
  [1, 1, 1], // 中
  [0, 0, 0], // 上
  [2, 2, 2], // 下
];
const BET_STEPS = [5, 10, 20, 50, 100, 200];
const STRIP_N = 24; // 滚轮符号条长度，定格 3 格在索引 21..23

/* ---------- DOM ---------- */
const $ = (id) => document.getElementById(id);
const strips = [...document.querySelectorAll(".strip")];
const coinsEl = $("coins"), betValEl = $("betVal"), lastWinEl = $("lastWin");
const spinBtn = $("spinBtn"), autoBtn = $("autoBtn"), winPop = $("winPop"), bigwinEl = $("bigwin");
const sndBtn = $("sndBtn"), payTableEl = $("payTable");

/* ---------- 状态 ---------- */
const S = {
  coins: parseInt(localStorage.getItem("fs_coins") || "1000", 10),
  betIdx: 1,
  auto: false,
  spinning: false,
  sound: localStorage.getItem("fs_sound") !== "0",
};

const bet = () => BET_STEPS[S.betIdx];
function saveCoins() {
  localStorage.setItem("fs_coins", String(S.coins));
  coinsEl.textContent = S.coins;
}

/* ---------- 音效（Web Audio 合成，无外部文件） ---------- */
let actx = null;
function ac() {
  if (!actx) actx = new (window.AudioContext || window.webkitAudioContext)();
  if (actx.state === "suspended") actx.resume();
  return actx;
}
function tone(freq, dur, { type = "square", vol = .18, at = 0, slide = 0 } = {}) {
  if (!S.sound) return;
  try {
    const c = ac(), t = c.currentTime + at;
    const o = c.createOscillator(), g = c.createGain();
    o.type = type; o.frequency.setValueAtTime(freq, t);
    if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(30, freq + slide), t + dur);
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(.0001, t + dur);
    o.connect(g).connect(c.destination);
    o.start(t); o.stop(t + dur + .02);
  } catch (e) { /* 忽略音频错误 */ }
}
const SFX = {
  tick: () => tone(180, .04, { type: "square", vol: .1 }),
  land: (r) => tone(140 + r * 60, .12, { type: "triangle", vol: .3, slide: -60 }),
  win: () => { [523, 659, 784, 1047].forEach((f, i) => tone(f, .16, { type: "square", vol: .2, at: i * .09 })); },
  bigwin: () => { [523, 659, 784, 1047, 1319, 1568].forEach((f, i) => tone(f, .22, { type: "square", vol: .22, at: i * .11 })); tone(2093, .5, { type: "triangle", vol: .18, at: .7 }); },
  lose: () => { tone(160, .15, { type: "sawtooth", vol: .12, slide: -60 }); tone(110, .22, { type: "sawtooth", vol: .1, at: .13, slide: -40 }); },
  bet: () => tone(600, .05, { type: "sine", vol: .15 }),
  refill: () => { [392, 523, 659, 784].forEach((f, i) => tone(f, .12, { type: "triangle", vol: .2, at: i * .07 })); },
};

/* ---------- 加权随机 ---------- */
function randSym() {
  let r = Math.random() * TOTAL_W;
  for (const s of SYMBOLS) { r -= s.weight; if (r < 0) return s.id; }
  return SYMBOLS[0].id;
}
function sym(id) { return SYMBOLS.find(s => s.id === id); }

/* ---------- 赔付判定：先定结果后播动画 ---------- */
function settle(grid, b) {
  let total = 0; const wins = []; // {line, sym, amt, mult, small}
  LINES.forEach((line, li) => {
    const cells = line.map((row, col) => grid[col][row]);
    const [a, bb, c] = cells;
    // 全部相同（含 3 星 / 2星+1水果 的百搭组合）
    if (a === bb && bb === c) {
      const m = sym(a).mult, amt = b * m;
      total += amt; wins.push({ line: li, sym: a, amt, mult: m });
      return;
    }
    // 百搭组合：两星 + 一水果 → 按该水果赔（三星已归上面）
    const stars = cells.filter(x => x === WILD).length;
    if (stars === 2) {
      const rest = cells.find(x => x !== WILD);
      const m = sym(rest).mult, amt = b * m;
      total += amt; wins.push({ line: li, sym: rest, amt, mult: m });
      return;
    }
    // 经典规则：任意两列樱桃 = 小奖
    const cherries = cells.filter(x => x === "cherry").length;
    if (cherries === 2) { total += b; wins.push({ line: li, sym: "cherry", amt: b, mult: 1, small: true }); }
  });
  return { total, wins };
}

/* ---------- 滚轮渲染 ---------- */
const POOL = SYMBOLS.map(s => s.ch);
function buildStrip(final3) {
  // 前 21 格乱序"过眼"，最后 3 格 = 定格结果（索引 21..23）
  const arr = new Array(STRIP_N);
  for (let i = 0; i < STRIP_N - 3; i++) arr[i] = POOL[Math.floor(Math.random() * POOL.length)];
  arr[STRIP_N - 3] = sym(final3[0]).ch;
  arr[STRIP_N - 2] = sym(final3[1]).ch;
  arr[STRIP_N - 1] = sym(final3[2]).ch;
  return arr.map((ch, i) => `<div class="cell" data-i="${i}">${ch}</div>`).join("");
}

function spinReel(col, final3, duration) {
  return new Promise(resolve => {
    const strip = strips[col];
    const cellH = strip.parentElement.clientHeight / 3;
    const target = -((STRIP_N - 3) * cellH); // 定格 3 格落入窗口
    strip.innerHTML = buildStrip(final3);
    void strip.offsetHeight; // 强制 reflow
    const t0 = performance.now();
    function frame(t) {
      const p = Math.min((t - t0) / duration, 1);
      // 两段缓动：前 70% 匀速快滚，后 30% easeOutCubic 减速
      let y;
      if (p < .7) {
        y = target * (p / .7) * .55; // 快滚段（走总位移 55%）
      } else {
        const q = (p - .7) / .3;
        const e = 1 - Math.pow(1 - q, 3);
        y = target * (.55 + .45 * e);
      }
      strip.style.transform = `translateY(${y}px)`;
      // 滴答音效（过格感）
      if (S.sound && Math.random() < .25) SFX.tick();
      if (p < 1) requestAnimationFrame(frame);
      else {
        strip.style.transform = `translateY(${target}px)`;
        SFX.land(col);
        resolve();
      }
    }
    requestAnimationFrame(frame);
  });
}

/* ---------- 中奖高亮 ---------- */
function highlight(wins) {
  wins.forEach(w => {
    LINES[w.line].forEach((row, col) => {
      const cell = strips[col].children[STRIP_N - 3 + row]; // 定格区索引 21..23
      if (cell) cell.classList.add("win");
    });
  });
}

/* ---------- 粒子庆祝 ---------- */
const fx = $("fx"), fctx = fx.getContext("2d");
let parts = [], fxRunning = false;
function resizeFx() { fx.width = innerWidth; fx.height = innerHeight; }
addEventListener("resize", resizeFx); resizeFx();
const GOLD = ["#ffd76a", "#ffe9a8", "#d9932a", "#ff9d4d", "#ffffff"];
function burst(n, big) {
  const cx = innerWidth / 2, cy = innerHeight * .42;
  for (let i = 0; i < n; i++) {
    const a = Math.random() * Math.PI * 2, sp = (big ? 4 : 2.5) + Math.random() * (big ? 9 : 5);
    parts.push({ x: cx, y: cy, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - (big ? 3 : 1.5),
      s: (big ? 4 : 3) + Math.random() * 5, c: GOLD[Math.floor(Math.random() * GOLD.length)],
      life: 1, decay: .008 + Math.random() * .012 });
  }
  if (!fxRunning) { fxRunning = true; requestAnimationFrame(fxLoop); }
}
function fxLoop() {
  fctx.clearRect(0, 0, fx.width, fx.height);
  parts = parts.filter(p => p.life > 0);
  for (const p of parts) {
    p.x += p.vx; p.y += p.vy; p.vy += .12; p.life -= p.decay;
    fctx.globalAlpha = Math.max(0, p.life);
    fctx.fillStyle = p.c;
    fctx.fillRect(p.x, p.y, p.s, p.s);
  }
  fctx.globalAlpha = 1;
  if (parts.length) requestAnimationFrame(fxLoop);
  else { fxRunning = false; fctx.clearRect(0, 0, fx.width, fx.height); }
}

/* ---------- 金币数字滚动 ---------- */
function rollCoins(from, to, ms = 700) {
  const t0 = performance.now();
  function f(t) {
    const p = Math.min((t - t0) / ms, 1);
    coinsEl.textContent = Math.round(from + (to - from) * (1 - Math.pow(1 - p, 2)));
    if (p < 1) requestAnimationFrame(f);
  }
  requestAnimationFrame(f);
}

/* ---------- 主流程 ---------- */
async function spin() {
  if (S.spinning) return;
  const b = bet();
  if (S.coins < b) { refill(); return; }
  S.spinning = true; spinBtn.disabled = true;
  S.coins -= b; saveCoins();
  lastWinEl.textContent = "0";

  // 1) 先定结果
  const grid = [0, 1, 2].map(() => [randSym(), randSym(), randSym()]);
  const { total, wins } = settle(grid, b);

  // 2) 播放动画（三列同时启动，依次停：1.1s / 1.4s / 1.7s）
  winPop.classList.remove("show"); bigwinEl.classList.remove("show");
  const durs = [1100, 1400, 1700];
  await Promise.all([0, 1, 2].map(c => spinReel(c, grid[c], durs[c])));

  // 3) 结算
  if (total > 0) {
    highlight(wins);
    const old = S.coins; S.coins += total; saveCoins();
    rollCoins(old, S.coins, Math.min(1600, 400 + total * 6));
    lastWinEl.textContent = total;
    if (total >= b * 15) {
      bigwinEl.querySelector(".bw-amount").textContent = "+" + total;
      bigwinEl.classList.add("show");
      SFX.bigwin(); burst(160, true);
      setTimeout(() => bigwinEl.classList.remove("show"), 2200);
      setTimeout(() => burst(80, true), 600);   // 金币雨
      setTimeout(() => burst(80, true), 1200);
    } else {
      const w = wins.reduce((a, x) => (x.amt > a.amt ? x : a), wins[0]);
      winPop.querySelector(".amt").textContent = "+" + w.amt;
      winPop.querySelector(".det").textContent =
        (wins.length > 1 ? wins.length + " 条线中奖 · " : "") + "×" + (w.amt / b);
      winPop.classList.add("show");
      SFX.win(); burst(40, false);
      setTimeout(() => winPop.classList.remove("show"), 1500);
    }
  } else {
    SFX.lose();
  }

  await new Promise(r => setTimeout(r, 500));
  S.spinning = false; spinBtn.disabled = false;

  // 自动旋转
  if (S.auto && S.coins >= bet()) setTimeout(spin, 650);
  else if (S.auto && S.coins < bet()) { S.auto = false; autoBtn.classList.remove("on"); }
}

/* ---------- 兜底：金币不足自动补充 ---------- */
function refill() {
  SFX.refill();
  const from = S.coins; S.coins = 1000; saveCoins();
  rollCoins(from, 1000, 600);
  flashMsg("💸 金币不够啦！已补充到 1000，继续加油～");
}
let flashT = null;
function flashMsg(txt) {
  winPop.querySelector(".amt").textContent = "💰";
  winPop.querySelector(".det").textContent = txt;
  winPop.classList.add("show");
  clearTimeout(flashT);
  flashT = setTimeout(() => winPop.classList.remove("show"), 1800);
}

/* ---------- 赔付表渲染 ---------- */
function renderPayTable() {
  payTableEl.innerHTML = SYMBOLS.map(s =>
    `<tr><td class="sym">${s.ch}</td><td class="name">${s.name}${s.id === WILD ? "（百搭）" : ""}</td>
     <td class="mult">×${s.mult}</td><td class="amount">${bet() * s.mult}</td></tr>`
  ).join("") +
  `<tr><td class="sym">🍒🍒</td><td class="name">任意两列樱桃</td>
   <td class="mult">×1</td><td class="amount">${bet()}</td></tr>`;
}

/* ---------- 事件 ---------- */
spinBtn.addEventListener("click", () => {
  if (S.spinning) return;
  spin();
});
autoBtn.addEventListener("click", () => {
  S.auto = !S.auto;
  autoBtn.classList.toggle("on", S.auto);
  SFX.bet();
  if (S.auto && !S.spinning) spin();
});
$("betMinus").addEventListener("click", () => {
  if (S.spinning) return;
  S.betIdx = Math.max(0, S.betIdx - 1); betValEl.textContent = bet(); SFX.bet(); renderPayTable();
});
$("betPlus").addEventListener("click", () => {
  if (S.spinning) return;
  S.betIdx = Math.min(BET_STEPS.length - 1, S.betIdx + 1); betValEl.textContent = bet(); SFX.bet(); renderPayTable();
});
sndBtn.addEventListener("click", () => {
  S.sound = !S.sound; localStorage.setItem("fs_sound", S.sound ? "1" : "0");
  sndBtn.textContent = S.sound ? "🔊" : "🔇";
  if (S.sound) SFX.bet();
});
addEventListener("keydown", (e) => {
  if (e.code === "Space") { e.preventDefault(); if (!S.spinning) spin(); }
  else if (e.key === "1") $("betMinus").click();
  else if (e.key === "2") $("betPlus").click();
});
addEventListener("pointerdown", () => ac(), { once: true }); // 首次点击解锁音频

/* ---------- 启动 ---------- */
coinsEl.textContent = S.coins;
betValEl.textContent = bet();
sndBtn.textContent = S.sound ? "🔊" : "🔇";
renderPayTable();
// 初始定格 3 行随机符号
[0, 1, 2].forEach(c => {
  strips[c].innerHTML = [0, 1, 2].map(() => {
    const id = randSym();
    return `<div class="cell">${sym(id).ch}</div>`;
  }).join("");
});
