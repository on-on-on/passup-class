// PASS UP 강의실 — 화면 흐름: 로그인 → 내 강의실 → 시청 → 편 완료
// 주소: #/ (내 강의실) · #/ep/<편> · #/watch/<편>[/<장면>] · #/done/<편>

import { createApi, kstToday } from "./api.js";
import { icon } from "./icons.js";
import { createBunnyPlayer, createPracticePlayer } from "./player.js";
import { applyRanges, sceneAt, doneCount, watchedRatio, fmt, pad2 } from "./progress.js";

const cfg = window.PASSUP_CONFIG || {};
const app = document.getElementById("app");
const RATES = [1, 1.25, 1.5, 2];
let api = null;
let user = null;
let cleanup = null;

// ───────────── 작은 도구 ─────────────
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const $ = (sel, root = app) => root.querySelector(sel);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* 저장 불가 */ } },
};
const logo = () => `<img class="logo" src="assets/logo.png" alt="PASS UP" onerror="this.outerHTML='<span class=&quot;logo-text&quot;>PASS UP</span>'">`;
const monthDay = (d) => { const [, m, dd] = d.split("-").map(Number); return `${m}월 ${dd}일`; };

function go(hash) {
  if (location.hash === hash) route();
  else location.hash = hash;
}

let toastTimer;
function toast(msg) {
  let el = $(".toast");
  if (!el) {
    el = document.createElement("div");
    el.className = "toast";
    el.setAttribute("role", "status");
    app.appendChild(el);
  }
  el.textContent = msg;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.remove(), 2600);
}

function openSheet({ title, dark = false, body, onPick }) {
  const back = document.createElement("div");
  back.className = "sheet-back";
  back.innerHTML = `<div class="sheet ${dark ? "dark" : ""}" role="dialog" aria-modal="true" aria-label="${esc(title)}">
    <div class="sheet-head"><h2>${esc(title)}</h2>
      <button class="icon-btn" data-close aria-label="닫기">${icon("x", { size: 22 })}</button></div>
    ${body}</div>`;
  const close = () => back.remove();
  back.addEventListener("click", (e) => {
    if (e.target === back || e.target.closest("[data-close]")) return close();
    const row = e.target.closest("[data-n]");
    if (row && onPick) onPick(Number(row.dataset.n), close);
  });
  app.appendChild(back);
  return close;
}

// 장면 그림 칸: 썸네일 / 문제 장면은 '문제 N' 칸 (정답 노출 금지) / 썸네일 없으면 장면 번호
function tile(sc, extra = "") {
  if (sc.quiz) return `<div class="tile quiz ${extra}"><span class="ph">${esc(sc.title)}</span></div>`;
  if (sc.thumbUrl) return `<div class="tile ${extra}"><img src="${esc(sc.thumbUrl)}" alt="" loading="lazy"></div>`;
  return `<div class="tile ${extra}"><span class="ph">${pad2(sc.n)}</span></div>`;
}

function segs(scenes, state, curN) {
  return `<div class="segs" aria-hidden="true">${scenes
    .map((sc) => `<span class="${state.scenes[sc.n]?.done ? "s-done" : sc.n === curN ? "s-now" : ""}"></span>`)
    .join("")}</div>`;
}

const okDot = (dark) =>
  `<span class="st"><span style="width:22px;height:22px;border-radius:999px;background:${dark ? "#F3F2EF" : "#0F766E"};display:flex;align-items:center;justify-content:center">${icon("check", { size: 13, width: 3, color: dark ? "#0B0C0C" : "#FFFFFF" })}</span></span>`;

function sceneListBody(scenes, state, curN, canGo, dark) {
  return `<div class="sheet-list">${scenes.map((sc) => {
    const done = state.scenes[sc.n]?.done;
    const ok = canGo(sc);
    return `<button class="srow ${sc.n === curN ? "cur" : ""} ${ok ? "" : "locked"}" data-n="${sc.n}">
      <span class="no">${pad2(sc.n)}</span><span class="tt">${esc(sc.title)}</span>
      ${done ? okDot(dark) : ok ? `<span class="st"></span>` : `<span class="st">${icon("lock", { size: 15, color: dark ? "#7C7B77" : "#A3A39F" })}</span>`}
    </button>`;
  }).join("")}</div>`;
}

const reachable = (state) => (sc) => !!state.completedAt || sc.start <= (state.maxReached || 0) + 0.5;

// ───────────── 라우터 ─────────────
async function route() {
  if (cleanup) { const c = cleanup; cleanup = null; await c(); }
  const [page, a, b] = location.hash.replace(/^#\/?/, "").split("/");
  user = await api.currentUser();
  if (!user) return renderLogin();
  if (page === "watch" && a) return renderWatch(a, b ? Number(b) : null);
  if (page === "done" && a) return renderDone(a);
  return renderHome(page === "ep" ? a : null);
}

function renderError(msg) {
  app.innerHTML = `<div class="screen login"><header>${logo()}</header>
    <div class="eyebrow">잠시 문제가 생겼어요</div><h1 style="font-size:22px">${esc(msg)}</h1>
    <div class="grow"></div>
    <button class="btn-dark" data-retry>다시 시도</button>
    <button class="btn-plain" data-out>로그아웃</button></div>`;
  $("[data-retry]").onclick = () => route();
  $("[data-out]").onclick = async () => { await api.signOut(); go("#/"); };
}

// ───────────── 로그인 (확정: FinalLogin) ─────────────
function renderLogin() {
  app.innerHTML = `<div class="screen login">
    <header>${logo()}</header>
    <div class="eyebrow">컴활 필기 강의실</div>
    <h1>학원에서 받은 아이디로<br>들어와 주세요</h1>
    <form id="loginForm" class="card" novalidate>
      <div class="field"><label for="uid">아이디</label>
        <input id="uid" type="text" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false" placeholder="예: 2601-07"></div>
      <div class="field"><label for="upw">비밀번호</label>
        <div class="pw-wrap"><input id="upw" type="password" autocomplete="current-password" placeholder="안내문에 적힌 비밀번호">
        <button type="button" class="icon-btn" data-eye aria-label="비밀번호 보기" aria-pressed="false">${icon("eye", { color: "#6B6B67" })}</button></div></div>
      <div class="hint">비밀번호를 잊었다면 담당 선생님께 말씀해 주세요.</div>
      <div class="error" role="alert" hidden></div>
    </form>
    <div class="grow"></div>
    <section class="notice">${icon("shieldCheck", { color: "#0F766E" })}
      <div>영상에는 <b>내 아이디가 함께 표시</b>돼요. 한 계정은 한 기기에서만 볼 수 있고, 녹화·공유는 금지예요.</div></section>
    <button class="btn-dark" type="submit" form="loginForm">들어가기</button>
  </div>`;

  const pw = $("#upw");
  $("[data-eye]").onclick = (e) => {
    const show = pw.type === "password";
    pw.type = show ? "text" : "password";
    e.currentTarget.setAttribute("aria-pressed", String(show));
    e.currentTarget.setAttribute("aria-label", show ? "비밀번호 숨기기" : "비밀번호 보기");
    e.currentTarget.innerHTML = icon(show ? "eyeOff" : "eye", { color: "#6B6B67" });
  };
  $("#loginForm").onsubmit = async (e) => {
    e.preventDefault();
    const btn = $("button[type=submit]");
    const err = $(".error");
    btn.disabled = true; btn.textContent = "확인 중…"; err.hidden = true;
    try {
      await api.signIn($("#uid").value, pw.value);
      go("#/");
    } catch (ex) {
      err.textContent = ex.message; err.hidden = false;
      btn.disabled = false; btn.textContent = "들어가기";
    }
  };
}

// ───────────── 내 강의실 (확정: FinalMain) ─────────────
function pickEpisode(open) {
  const unfinished = open.filter((e) => !e.state?.completedAt);
  const recent = unfinished.filter((e) => e.state?.lastWatchedAt).sort((a, b) => (a.state.lastWatchedAt < b.state.lastWatchedAt ? 1 : -1));
  return recent[0] || unfinished[0] || open[open.length - 1] || null;
}

async function renderHome(selId) {
  app.innerHTML = `<div class="screen"><div class="loading">불러오는 중…</div></div>`;
  let home;
  try { home = await api.loadHome(); } catch (e) { return renderError(e.message); }
  const { me, episodes } = home;
  const expired = me.daysLeft !== null && me.daysLeft < 0;
  const open = expired ? [] : episodes.filter((e) => e.isOpen);
  const sel = open.find((e) => e.id === selId) || pickEpisode(open);

  let detail = null;
  if (sel) { try { detail = await api.loadEpisode(sel.id); } catch (e) { toast(e.message); } }

  const today = kstToday();
  const newToday = episodes.filter((e) => e.opensOn === today).length;
  const st = detail?.state;
  const completed = !!st?.completedAt;

  let h1 = "이어서 볼까요?";
  if (expired) h1 = "수강 기간이 끝났어요";
  else if (!sel) h1 = "곧 열려요";
  else if (completed) h1 = "다시 볼까요?";
  else if (!st?.resumeAt) h1 = "오늘 볼 영상이에요";

  const subParts = [me.className || "컴활 필기"];
  if (newToday && !expired) subParts.push(`오늘 새로 열린 영상 ${newToday}편`);
  let sub = esc(subParts.join(" · "));
  if (expired) sub = "연장이 필요하면 담당 선생님께 말씀해 주세요.";
  else if (me.daysLeft !== null && me.daysLeft <= 14) sub += ` · <span class="left">${me.daysLeft}일 남음</span>`;

  const chips = episodes.map((e) => {
    const locked = expired || !e.isOpen;
    return `<button class="chip ${sel && e.id === sel.id ? "on" : ""}" data-ep="${esc(e.id)}" ${locked ? 'data-locked="1"' : ""}>
      ${locked ? icon("lock", { size: 13, width: 2.4, color: "#8A8A86" }) : ""}${e.part}편 ${esc(e.title)}</button>`;
  }).join("");

  let main = "";
  if (detail) {
    const { episode, scenes } = detail;
    const atEnd = completed && st.resumeAt >= episode.duration - 3;
    const cur = atEnd ? scenes[0] : sceneAt(scenes, st.resumeAt);
    const canGo = reachable(st);
    main = `
    <a class="card resume" href="#/watch/${esc(episode.id)}" aria-label="${esc(episode.title)} ${completed ? "다시 보기" : "이어서 보기"}">
      <div class="thumb">${tile(cur, "full")}<span class="badge-dark">장면 ${pad2(cur.n)} / ${scenes.length}</span></div>
      <div class="info">
        <span class="play-fab">${icon("play", { color: "#FFFFFF" })}</span>
        <div class="unit">${esc(episode.unit)} · ${episode.part}편</div>
        <div class="title">${esc(episode.title)}</div>
        <div class="now">${completed ? "다 봤어요" : st.resumeAt ? "지금" : "처음"} · ${esc(cur.title)}</div>
        <div class="bar">${segs(scenes, st, completed ? 0 : cur.n)}<span class="count">${doneCount(scenes, st)}<span> / ${scenes.length}</span></span></div>
      </div>
    </a>
    <section class="scenes-sec">
      <div class="sec-head"><h2>이 편의 장면</h2>
        <button class="more" data-all>전체 ${scenes.length}개${icon("chevronRight", { size: 16, color: "#6B6B67" })}</button></div>
      <div class="strip">${scenes.map((sc) => `
        <button class="strip-item ${canGo(sc) ? "" : "locked"}" data-n="${sc.n}">
          <div class="tile-wrap" style="position:relative">${tile(sc)}
            ${st.scenes[sc.n]?.done
              ? `<span class="tick" aria-label="봄">${icon("check", { size: 13, width: 3, color: "#FFFFFF" })}</span>`
              : canGo(sc) ? "" : `<span class="tick lock" aria-label="아직 못 넘어감">${icon("lock", { size: 12, width: 2.4, color: "#8A8A86" })}</span>`}</div>
          <div class="no">${pad2(sc.n)}</div><div class="tt">${esc(sc.title)}</div>
        </button>`).join("")}</div>
    </section>`;
  } else {
    main = `<div class="card empty-card">${expired ? "수강 기간이 지나 영상을 볼 수 없어요." : "아직 열린 영상이 없어요. 수업 진도에 맞춰 하나씩 열려요."}</div>`;
  }

  app.innerHTML = `<div class="screen">
    <header class="home-head">${logo()}
      <div class="head-right">
        <button class="list-btn" data-list aria-label="전체 편 목록" aria-haspopup="dialog"><span>${icon("list", { size: 17, color: "#121212" })}</span></button>
        <button class="id-pill" data-me>${icon("user", { size: 16, color: "#6B6B67" })}${esc(me.loginId || user.loginId)}</button>
      </div></header>
    <div class="home-body">
      <section class="home-title"><h1>${h1}</h1><div class="sub">${sub}</div></section>
      <nav class="chips" aria-label="편 고르기">${chips}</nav>
      ${main}
    </div>
    <nav class="tabbar" aria-label="메뉴">
      <button class="tab on" aria-current="page">${icon("monitorPlay", { size: 22 })}강의실</button>
      <button class="tab" data-cbt>${icon("clipboardCheck", { size: 22 })}문제 풀기</button>
      <button class="tab" data-me>${icon("user", { size: 22 })}내 정보</button>
    </nav>
  </div>`;

  app.querySelectorAll("[data-ep]").forEach((b) => (b.onclick = () => {
    const e = episodes.find((x) => x.id === b.dataset.ep);
    if (b.dataset.locked) return toast(expired ? "수강 기간이 끝났어요." : e.opensOn ? `${monthDay(e.opensOn)}에 열려요.` : "준비 중인 영상이에요.");
    go(`#/ep/${e.id}`);
  }));
  app.querySelectorAll("[data-me]").forEach((b) => (b.onclick = () => openInfo(me)));
  $("[data-list]").onclick = () => openEpisodeList(home, sel?.id, expired);
  $("[data-cbt]").onclick = () => openCbt(sel?.cbtUrl);

  if (detail) {
    const { episode, scenes } = detail;
    const canGo = reachable(st);
    const goScene = (n) => {
      const sc = scenes.find((s) => s.n === n);
      if (!canGo(sc)) return toast("앞 장면을 먼저 봐 주세요.");
      go(`#/watch/${episode.id}/${n}`);
    };
    app.querySelectorAll(".strip-item").forEach((b) => (b.onclick = () => goScene(Number(b.dataset.n))));
    $("[data-all]").onclick = () => openSheet({
      title: `${episode.title} · 장면 ${scenes.length}개`,
      body: sceneListBody(scenes, st, completed ? 0 : sceneAt(scenes, st.resumeAt).n, canGo, false),
      onPick: (n, close) => { close(); goScene(n); },
    });
  }
}

// ───────────── 전체 편 목록 (확정: ListOpen) ─────────────
// 한 편 = 장면 수(8 / 18), 전체 = 진도율 %(완료 장면 ÷ 열린 편 전체 장면)
const RING = 2 * Math.PI * 11.5;

function epDot(e, locked) {
  if (locked) return `<span class="dot lock">${icon("lock", { size: 13, width: 2.4, color: "#8A8A86" })}</span>`;
  if (e.state?.completedAt) return `<span class="dot done">${icon("check", { size: 13, width: 3, color: "#FFFFFF" })}</span>`;
  const frac = e.sceneCount ? Math.min(1, e.doneCount / e.sceneCount) : 0;
  return `<span class="dot ring"><svg width="28" height="28" viewBox="0 0 28 28" aria-hidden="true">
    <circle cx="14" cy="14" r="11.5" fill="#FFFFFF" stroke="#C9E3DF" stroke-width="3"/>
    ${frac > 0 ? `<circle cx="14" cy="14" r="11.5" fill="none" stroke="#0F766E" stroke-width="3" stroke-linecap="round" stroke-dasharray="${(frac * RING).toFixed(1)} ${RING.toFixed(1)}" transform="rotate(-90 14 14)"/>` : ""}
  </svg>${icon("play", { size: 10, color: "#0F766E", cls: "ring-play" })}</span>`;
}

function epSub(e, locked, today) {
  if (locked) return e.opensOn ? `${monthDay(e.opensOn)} 열려요` : "준비 중";
  if (e.state?.completedAt) return "다 봤어요";
  const count = `장면 ${e.doneCount} / ${e.sceneCount}`;
  if (e.state?.resumeAt || e.doneCount) return `보는 중 · ${count}`;
  return `${e.opensOn === today ? "새로 열림" : "열림"} · ${count}`;
}

function openEpisodeList(home, selId, expired) {
  const { me, episodes } = home;
  const today = kstToday();
  const isLocked = (e) => expired || !e.isOpen;
  const open = episodes.filter((e) => !isLocked(e));
  const total = open.reduce((n, e) => n + e.sceneCount, 0);
  const done = open.reduce((n, e) => n + e.doneCount, 0);
  const summary = expired ? "수강 기간이 끝났어요" : total ? `진도율 <b>${Math.round((done / total) * 100)}%</b>` : "아직 열린 영상이 없어요";

  // 단원별 묶음 (편 순서 그대로)
  const units = [];
  for (const e of episodes) {
    let u = units.find((x) => x.code === e.unit);
    if (!u) units.push((u = { code: e.unit, eps: [] }));
    u.eps.push(e);
  }
  const selUnit = episodes.find((e) => e.id === selId)?.unit;
  const unitMeta = (u) => {
    const opened = u.eps.filter((e) => !isLocked(e));
    if (!opened.length) {
      const next = u.eps.map((e) => e.opensOn).filter(Boolean).sort()[0];
      return next && !expired ? `${monthDay(next)} 열려요` : "준비 중";
    }
    if (u.eps.every((e) => e.state?.completedAt)) return "다 봤어요";
    return `${u.eps.length}편`;
  };

  const back = document.createElement("div");
  back.className = "drawer-back";
  back.innerHTML = `<aside class="drawer" role="dialog" aria-modal="true" aria-label="전체 편">
    <div class="drawer-head"><h2>전체 편</h2>
      <button class="icon-btn" data-close aria-label="닫기">${icon("x", { size: 22, color: "#121212" })}</button></div>
    <div class="drawer-sum">${esc(me.className || "컴활 필기")} · ${summary}</div>
    <div class="drawer-list">${units.map((u, i) => {
      const allLocked = u.eps.every(isLocked);
      const expanded = u.code === selUnit || (!selUnit && i === 0);
      return `${i ? '<div class="unit-line"></div>' : ""}
      <section class="unit">
        <button class="unit-head ${allLocked ? "muted" : ""}" data-unit aria-expanded="${expanded}">
          <span class="code">${esc(u.code)}</span><span class="meta">${unitMeta(u)}</span>
          ${icon("chevronRight", { size: 18, color: expanded ? "#6B6B67" : "#B5B5B0", cls: "chev" })}
        </button>
        <div class="unit-eps" ${expanded ? "" : "hidden"}>${u.eps.map((e) => {
          const locked = isLocked(e);
          const cur = e.id === selId;
          return `<button class="ep-row ${cur ? "cur" : ""} ${locked ? "locked" : ""}" data-ep="${esc(e.id)}" ${cur ? 'aria-current="true"' : ""}>
            ${epDot(e, locked)}
            <span class="ep-txt"><span class="t">${e.part}편 ${esc(e.title)}</span><span class="s">${epSub(e, locked, today)}</span></span>
          </button>`;
        }).join("")}</div>
      </section>`;
    }).join("")}</div>
  </aside>`;

  const opener = document.activeElement;
  const drawer = back.querySelector(".drawer");
  let closing = false;
  const close = () => {
    if (closing) return;
    closing = true;
    document.removeEventListener("keydown", onKey);
    back.classList.remove("in");
    const done = () => { back.remove(); opener?.focus?.({ preventScroll: true }); };
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) done();
    else setTimeout(done, 250);
  };
  const onKey = (e) => { if (e.key === "Escape") close(); };
  document.addEventListener("keydown", onKey);

  back.addEventListener("click", (ev) => {
    if (ev.target === back || ev.target.closest("[data-close]")) return close();
    const uh = ev.target.closest("[data-unit]");
    if (uh) {
      const open = uh.getAttribute("aria-expanded") !== "true";
      uh.setAttribute("aria-expanded", String(open));
      uh.nextElementSibling.hidden = !open;
      uh.querySelector(".chev").setAttribute("stroke", open ? "#6B6B67" : "#B5B5B0");
      return;
    }
    const row = ev.target.closest("[data-ep]");
    if (row) {
      const e = episodes.find((x) => x.id === row.dataset.ep);
      if (isLocked(e)) return toast(expired ? "수강 기간이 끝났어요." : e.opensOn ? `${monthDay(e.opensOn)}에 열려요.` : "준비 중인 영상이에요.");
      close();
      if (e.id !== selId) go(`#/ep/${e.id}`);
    }
  });

  // 오른쪽으로 밀어서 닫기
  let sx = null, dx = 0;
  drawer.addEventListener("pointerdown", (ev) => { if (ev.pointerType !== "mouse") { sx = ev.clientX; dx = 0; } });
  drawer.addEventListener("pointermove", (ev) => {
    if (sx === null) return;
    dx = Math.max(0, ev.clientX - sx);
    if (dx > 6) drawer.style.transform = `translateX(${dx}px)`;
  });
  const endSwipe = () => {
    if (sx === null) return;
    sx = null;
    drawer.style.transform = "";
    if (dx > 70) close();
  };
  drawer.addEventListener("pointerup", endSwipe);
  drawer.addEventListener("pointercancel", endSwipe);

  app.appendChild(back);
  void back.offsetWidth; // 시작 위치(화면 밖)를 먼저 확정해야 밀려 나오는 움직임이 보임
  back.classList.add("in");
  // 포커스는 다 나온 뒤에, 화면을 끌어당기지 않게 (전에는 이 때문에 화면 전체가 옆으로 밀렸다 돌아옴)
  setTimeout(() => { if (!closing) back.querySelector("[data-close]").focus({ preventScroll: true }); }, 260);
}

function openCbt(url) {
  const target = url || cfg.CBT_URL;
  if (!target) return toast("문제 풀기는 곧 연결돼요.");
  window.open(target, "_blank", "noopener");
}

function openInfo(me) {
  const period = me.daysLeft === null ? "제한 없음" : me.daysLeft < 0 ? "끝남" : `${me.daysLeft}일 남음`;
  const close = openSheet({
    title: "내 정보",
    body: `<div class="info-rows">
      <div class="r"><span>아이디</span><span>${esc(me.loginId || user.loginId)}</span></div>
      <div class="r"><span>반</span><span>${esc(me.className || "-")}</span></div>
      <div class="r"><span>수강 기간</span><span>${period}</span></div>
      <button class="btn-plain" data-logout>${icon("logOut", { size: 18 })}로그아웃</button></div>`,
  });
  $("[data-logout]").onclick = async () => { close(); await api.signOut(); go("#/"); };
}

// ───────────── 시청 (확정: FinalWatch) ─────────────
const WM_SPOTS = [
  [["9%", "33%"], ["50%", "68%"]],
  [["38%", "20%"], ["12%", "56%"]],
  [["52%", "42%"], ["18%", "80%"]],
];

async function renderWatch(id, startN) {
  app.innerHTML = `<div class="watch"><div class="loading" style="height:100%;color:#9C9B97">불러오는 중…</div></div>`;
  let data;
  try { data = await api.loadEpisode(id); } catch (e) { toast(e.message); return go("#/"); }
  const { episode, scenes } = data;
  const dur = episode.duration;
  let server = data.state;
  let completed = !!server.completedAt;
  let maxReached = server.maxReached || 0;

  const startSc = startN ? scenes.find((s) => s.n === startN) : null;
  let startAt = startSc ? startSc.start : completed && server.resumeAt >= dur - 3 ? 0 : server.resumeAt || 0;
  if (!completed) startAt = Math.min(startAt, maxReached);

  const fsOK = !!(document.fullscreenEnabled || document.webkitFullscreenEnabled);
  const marks = scenes.slice(1).map((sc) => `<span class="mark" style="left:${((sc.start / dur) * 100).toFixed(2)}%"></span>`).join("");
  const wm = (i) => `<div class="wm" data-wm="${i}" aria-hidden="true">${esc(user.loginId)}</div>`;

  app.innerHTML = `<div class="watch">
    <div class="video-host" id="vh"></div>
    <div class="video-veil" id="veil" aria-hidden="true">${wm(0)}${wm(1)}</div>
    <header class="w-head">
      <div class="row">
        <button class="icon-btn" data-close aria-label="닫기">${icon("x", { size: 22, color: "#F3F2EF" })}</button>
        <div class="mid"><div class="t1">${esc(episode.title)}</div><div class="t2" id="t2"></div></div>
        <span style="width:44px"></span>
      </div>
      <div id="topsegs"></div>
    </header>
    <div class="w-side">
      <button class="round" data-rate aria-label="재생 속도">1×</button>
      <button class="round" data-list aria-label="장면 목차">${icon("listVideo")}</button>
      ${fsOK ? `<button class="round" data-fs aria-label="꽉 차게 보기">${icon("maximize")}</button>` : ""}
    </div>
    <section class="w-panel">
      <div class="w-scene"><span class="no" id="scno"></span><span class="tt" id="sctt"></span></div>
      <div class="scrub" id="scrub" role="slider" tabindex="0" aria-label="재생 위치" aria-valuemin="0" aria-valuemax="${Math.round(dur)}">
        <div class="reach"></div><div class="fill"></div>${marks}<div class="knob"></div></div>
      <div class="times"><span id="tcur">0:00</span><span>${fmt(dur)}</span></div>
      <div class="w-ctrls">
        <button class="skip" data-back aria-label="10초 뒤로">${icon("back10", { size: 30, width: 1.7 })}<span>10</span></button>
        <button class="bigplay" data-play aria-label="재생">${icon("play", { size: 24, color: "#0B0C0C" })}</button>
        <button class="skip" data-fwd aria-label="10초 앞으로">${icon("fwd10", { size: 30, width: 1.7 })}<span>10</span></button>
      </div>
      <div class="w-note" id="note"></div>
    </section>
  </div>`;

  const el = {
    veil: $("#veil"), t2: $("#t2"), top: $("#topsegs"), no: $("#scno"), tt: $("#sctt"), cur: $("#tcur"), note: $("#note"),
    scrub: $("#scrub"), fill: $("#scrub .fill"), reach: $("#scrub .reach"), knob: $("#scrub .knob"),
    play: $("[data-play]"), back: $("[data-back]"), fwd: $("[data-fwd]"), rate: $("[data-rate]"), fs: $("[data-fs]"),
  };

  // 재생 상태
  let t = startAt, lastT = null, playing = false, cur = null, pending = [], dragging = null, saving = null;
  // 이어보기 시작점: 재생 전에 보낸 이동 명령을 재생기가 무시할 수 있음(아이폰·DRM) → 실제로 그 자리에 갈 때까지 다시 보내고,
  // 그 사이 재생기가 알려 주는 0초 근처 시간으로 이어보기 위치를 덮어쓰지 않는다.
  let startPending = startAt > 0.5, startTries = 0, startSeekAt = 0;
  function applyStart() {
    if (!startPending || performance.now() - startSeekAt < 800) return;
    if (++startTries > 6) { startPending = false; return; } // 끝내 안 되면 포기(재생기 시간을 따름)
    startSeekAt = performance.now();
    player.seek(startAt);
  }
  let rate = store.get("passup-rate", 1);
  if (!RATES.includes(rate)) rate = 1;
  let player = null;
  let disposed = false;

  const limit = () => (completed ? dur : maxReached);
  const localState = () => applyRanges(scenes, dur, server, [...pending, ...(cur ? [cur] : [])], t);

  function ui() {
    const shown = dragging ?? t;
    const sc = sceneAt(scenes, shown);
    const ls = localState();
    el.t2.textContent = `${episode.unit} · ${episode.part}편 · 장면 ${pad2(sc.n)} / ${scenes.length}`;
    el.no.textContent = pad2(sc.n);
    el.tt.textContent = sc.title;
    el.top.innerHTML = segs(scenes, ls, sc.n);
    const pct = (x) => `${Math.min(100, (x / dur) * 100).toFixed(2)}%`;
    el.fill.style.width = pct(shown);
    el.knob.style.left = pct(shown);
    el.reach.style.width = pct(limit());
    el.cur.textContent = fmt(shown);
    el.scrub.setAttribute("aria-valuenow", String(Math.round(shown)));
    el.fwd.disabled = !completed && maxReached - t < 1;
    el.note.textContent = completed ? "" : "앞으로는 본 곳까지만 넘길 수 있어요";
    el.rate.textContent = `${rate}×`;
    el.rate.setAttribute("aria-label", `재생 속도 ${rate}배`);
  }

  function setPlaying(p) {
    playing = p;
    el.play.innerHTML = icon(p ? "pause" : "play", { size: 24, color: "#0B0C0C" });
    el.play.setAttribute("aria-label", p ? "일시정지" : "재생");
  }

  // 실제로 재생된 구간만 모은다. 앞으로 건너뛰면 본 곳 끝으로 되돌린다.
  function onTime(x) {
    if (startPending) {
      if (Math.abs(x - startAt) < 1.5) startPending = false;
      else if (startTries <= 6) { if (playing) applyStart(); lastT = startAt; t = startAt; ui(); return; }
      else startPending = false;
    }
    const thr = Math.max(2, 1.6 * rate);
    const d = lastT === null ? null : x - lastT;
    if (playing && d !== null && d > 0 && d <= thr) {
      if (cur && Math.abs(cur[1] - lastT) < 0.01) cur[1] = x;
      else { if (cur && cur[1] - cur[0] > 0.2) pending.push(cur); cur = [lastT, x]; }
      if (x > maxReached) maxReached = Math.min(x, dur);
    } else if (d !== null && d !== 0) {
      if (cur && cur[1] - cur[0] > 0.2) pending.push(cur);
      cur = null;
      if (!completed && x > maxReached + 1) {
        player.seek(maxReached);
        toast("앞으로는 본 곳까지만 넘길 수 있어요.");
        lastT = maxReached; t = maxReached; ui();
        return;
      }
    }
    lastT = x; t = x;
    ui();
  }

  async function flush() {
    if (saving) return saving;
    const ranges = [...pending, ...(cur && cur[1] - cur[0] > 0.2 ? [cur] : [])].map((r) => [+r[0].toFixed(2), +r[1].toFixed(2)]);
    if (!ranges.length && Math.abs(t - server.resumeAt) < 1) return;
    pending = [];
    if (cur) cur = [cur[1], cur[1]];
    saving = (async () => {
      try {
        server = await api.saveProgress(episode.id, t, ranges);
        maxReached = Math.max(maxReached, server.maxReached);
        if (server.completedAt) completed = true;
      } catch (e) {
        pending = ranges.concat(pending);
        console.warn(e);
      } finally {
        saving = null;
      }
    })();
    return saving;
  }

  function seekTo(x) {
    startPending = false; // 사용자가 직접 옮기면 그 자리를 따름
    x = Math.max(0, Math.min(x, limit()));
    if (cur && cur[1] - cur[0] > 0.2) pending.push(cur);
    cur = null;
    player?.seek(x);
    lastT = x; t = x; ui();
  }

  function canGo(sc) { return completed || sc.start <= maxReached + 0.5; }

  function openList() {
    const curN = sceneAt(scenes, t).n;
    openSheet({
      title: "장면 목차", dark: true,
      body: sceneListBody(scenes, localState(), curN, canGo, true),
      onPick: (n, close) => {
        const sc = scenes.find((s) => s.n === n);
        if (!canGo(sc)) return toast("앞 장면을 먼저 봐 주세요.");
        close(); seekTo(sc.start);
      },
    });
  }

  // 워터마크: 아이디를 흐리게, 자리는 고정 (움직이면 눈에 걸린다는 의견, 2026-12-03)
  let wmIdx = 0;
  const placeWm = () => {
    WM_SPOTS[wmIdx % WM_SPOTS.length].forEach(([l, tp], i) => {
      const m = el.veil.querySelector(`[data-wm="${i}"]`);
      m.style.left = l; m.style.top = tp;
    });
    wmIdx++;
  };
  placeWm();
  const saveTimer = setInterval(flush, 10000);
  const onHide = () => { if (document.visibilityState === "hidden") flush(); };
  document.addEventListener("visibilitychange", onHide);
  window.addEventListener("pagehide", flush);
  const onFs = () => {
    if (!el.fs) return;
    const on = !!(document.fullscreenElement || document.webkitFullscreenElement);
    el.fs.innerHTML = icon(on ? "minimize" : "maximize");
    el.fs.setAttribute("aria-label", on ? "꽉 차게 보기 끄기" : "꽉 차게 보기");
  };
  document.addEventListener("fullscreenchange", onFs);
  document.addEventListener("webkitfullscreenchange", onFs);

  cleanup = async () => {
    disposed = true;
    clearInterval(saveTimer);
    document.removeEventListener("visibilitychange", onHide);
    window.removeEventListener("pagehide", flush);
    document.removeEventListener("fullscreenchange", onFs);
    document.removeEventListener("webkitfullscreenchange", onFs);
    try { player?.pause(); } catch { /* 닫힘 */ }
    await Promise.race([flush(), sleep(1500)]);
    player?.destroy();
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    else if (document.webkitFullscreenElement) document.webkitExitFullscreen?.();
  };

  ui();

  // 재생기 붙이기
  try {
    if (api.practice) player = createPracticePlayer($("#vh"), dur, scenes, sceneAt);
    else {
      const v = await api.videoUrl(episode.id);
      if (disposed) return;
      player = await createBunnyPlayer($("#vh"), v.url);
    }
  } catch (e) {
    el.note.textContent = e.message;
    toast(e.message);
    return;
  }
  if (disposed) { player.destroy(); return; }

  player.on("ready", () => {
    player.setRate(rate);
    if (startPending) { startSeekAt = performance.now(); startTries = 1; player.seek(startAt); }
    lastT = startAt; t = startAt; ui();
  });
  player.on("time", onTime);
  player.on("play", () => {
    setPlaying(true);
    if (startPending) { startSeekAt = 0; applyStart(); }
    el.veil.classList.remove("pass");
    $(".tap-hint")?.remove();
  });
  player.on("pause", () => { setPlaying(false); flush(); });
  player.on("blocked", () => {
    // 아이폰 등: 사이트 버튼으로는 첫 재생이 안 될 수 있음 → 재생기 화면을 직접 한 번 누르게 함
    el.veil.classList.add("pass");
    if (!$(".tap-hint")) {
      const h = document.createElement("div");
      h.className = "tap-hint";
      h.textContent = "영상 화면을 한 번 눌러 재생을 시작해 주세요";
      $(".watch").appendChild(h);
    }
  });
  player.on("error", (why) => {
    const msg = why === "timeout" ? "영상을 불러오지 못했어요. 닫고 다시 열어 주세요." : "영상 재생 중 문제가 생겼어요.";
    el.note.textContent = msg; toast(msg);
  });
  player.on("ended", async () => {
    setPlaying(false);
    await flush();
    if (completed) return go(`#/done/${episode.id}`);
    const miss = scenes.filter((s) => !server.scenes[s.n]?.done).map((s) => pad2(s.n));
    toast(`덜 본 장면이 있어요: ${miss.join(", ")}`);
    openList();
  });

  // 조작
  const toggle = () => (playing ? player.pause() : player.play());
  el.play.onclick = toggle;
  el.veil.onclick = toggle;
  el.back.onclick = () => seekTo(t - 10);
  el.fwd.onclick = () => seekTo(Math.min(t + 10, limit()));
  el.rate.onclick = () => {
    rate = RATES[(RATES.indexOf(rate) + 1) % RATES.length];
    store.set("passup-rate", rate);
    player.setRate(rate); ui();
  };
  $("[data-list]").onclick = openList;
  $("[data-close]").onclick = () => go("#/");
  if (el.fs) el.fs.onclick = () => {
    const on = document.fullscreenElement || document.webkitFullscreenElement;
    const root = document.documentElement;
    if (on) (document.exitFullscreen || document.webkitExitFullscreen).call(document);
    else (root.requestFullscreen || root.webkitRequestFullscreen).call(root);
  };

  // 재생 막대 끌기: 본 곳까지만
  const posAt = (clientX) => {
    const r = el.scrub.getBoundingClientRect();
    return Math.max(0, Math.min(1, (clientX - r.left) / r.width)) * dur;
  };
  el.scrub.addEventListener("pointerdown", (e) => {
    el.scrub.setPointerCapture(e.pointerId);
    dragging = Math.min(posAt(e.clientX), limit()); ui();
  });
  el.scrub.addEventListener("pointermove", (e) => {
    if (dragging === null) return;
    const want = posAt(e.clientX);
    dragging = Math.min(want, limit());
    if (want > limit() + 1) el.note.textContent = "앞으로는 본 곳까지만 넘길 수 있어요";
    ui();
  });
  const endDrag = () => {
    if (dragging === null) return;
    const x = dragging; dragging = null; seekTo(x);
  };
  el.scrub.addEventListener("pointerup", endDrag);
  el.scrub.addEventListener("pointercancel", () => { dragging = null; ui(); });
  el.scrub.addEventListener("keydown", (e) => {
    if (e.key === "ArrowLeft") { e.preventDefault(); seekTo(t - 5); }
    if (e.key === "ArrowRight") { e.preventDefault(); seekTo(Math.min(t + 5, limit())); }
  });
}

// ───────────── 편 완료 (확정: FinalDone) ─────────────
async function renderDone(id) {
  app.innerHTML = `<div class="screen"><div class="loading">불러오는 중…</div></div>`;
  let data, home;
  try { [data, home] = await Promise.all([api.loadEpisode(id), api.loadHome()]); } catch (e) { return renderError(e.message); }
  const { episode, scenes, state } = data;
  if (!state.completedAt) return go(`#/watch/${id}`);

  const today = kstToday();
  const eps = home.episodes;
  const next = eps[eps.findIndex((e) => e.id === id) + 1] || null;
  const quizN = scenes.filter((s) => s.quiz).length;
  const last = scenes[scenes.length - 1];
  const pct = Math.round(watchedRatio(scenes, episode.duration, state) * 100);
  const cbt = episode.cbtUrl || cfg.CBT_URL;

  let nextCard = "";
  if (next) {
    const tag = next.isOpen
      ? `<span class="tag new">${next.opensOn === today ? "새로 열림" : "열림"}</span>`
      : `<span class="tag gray">${next.opensOn ? `${monthDay(next.opensOn)} 열림` : "준비 중"}</span>`;
    nextCard = `<button class="link-card" data-next>
      <span class="sq">${next.part}편</span>
      <div class="body"><div>${tag}</div><div class="nm">${esc(next.title)}</div></div>
      ${icon("chevronRight", { color: "#A3A39F" })}</button>`;
  }

  app.innerHTML = `<div class="screen done-screen">
    <header><button class="icon-btn" data-close aria-label="닫기">${icon("x", { size: 22, color: "#121212" })}</button></header>
    <span class="done-check">${icon("check", { size: 36, width: 3, color: "#FFFFFF" })}</span>
    <h1>${esc(episode.title)} 편을<br>끝까지 봤어요</h1>
    <div class="unit">${esc(episode.unit)} · ${episode.part}편</div>
    <section class="card stat">
      <div class="lbl">본 장면</div>
      <div class="big"><b>${doneCount(scenes, state)}</b><span>/ ${scenes.length}</span></div>
      ${segs(scenes, state, 0)}
      <div class="row3">
        <div><div class="k">본 구간</div><div class="v">${pct}%</div></div>
        <div><div class="k">영상 속 문제</div><div class="v">${quizN}개</div></div>
        <div><div class="k">길이</div><div class="v">${fmt(episode.duration)}</div></div>
      </div>
    </section>
    ${nextCard}
    <button class="link-card" data-summary style="padding:12px 14px 12px 12px">
      ${tile(last)}
      <div class="body"><div class="k">장면 ${last.n} · 한 장 요약</div><div class="t">${esc(last.title)}</div></div>
      ${icon("chevronRight", { color: "#A3A39F" })}</button>
    <div class="grow"></div>
    <button class="btn-dark" data-cbt>${esc(episode.unit)} 문제 풀러 가기${icon("arrowRight", { size: 18, color: "#F4F4F1" })}</button>
    <button class="btn-plain" data-after>${next?.isOpen ? `${next.part}편 이어서 보기` : "강의실로"}</button>
  </div>`;

  $("[data-close]").onclick = () => go(`#/ep/${id}`);
  $("[data-summary]").onclick = () => go(`#/watch/${id}/${last.n}`);
  $("[data-cbt]").onclick = () => openCbt(cbt);
  $("[data-after]").onclick = () => go(next?.isOpen ? `#/watch/${next.id}` : `#/ep/${id}`);
  const nb = $("[data-next]");
  if (nb) nb.onclick = () => {
    if (next.isOpen) return go(`#/ep/${next.id}`);
    toast(next.opensOn ? `${monthDay(next.opensOn)}에 열려요.` : "준비 중인 영상이에요.");
  };
}

// ───────────── 시작 ─────────────
(async () => {
  if (cfg.PRACTICE) {
    const p = document.createElement("div");
    p.className = "practice-pill";
    p.textContent = "연습 모드";
    document.body.appendChild(p);
  } else if (!cfg.SUPABASE_URL || !cfg.SUPABASE_ANON_KEY) {
    app.innerHTML = `<div class="screen login"><header>${logo()}</header>
      <div class="eyebrow">설정 필요</div><h1 style="font-size:22px">config.js 에 Supabase 주소와 공개 키를 넣어 주세요.</h1></div>`;
    return;
  }
  try {
    api = await createApi(cfg);
  } catch (e) {
    console.error(e);
    app.innerHTML = `<div class="screen login"><header>${logo()}</header><h1 style="font-size:22px;margin-top:40px">강의실을 열지 못했어요. 인터넷 연결을 확인해 주세요.</h1></div>`;
    return;
  }
  window.addEventListener("hashchange", route);
  route();
})();
