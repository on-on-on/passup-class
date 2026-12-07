// PASS UP 강의실 — 화면 흐름: 로그인 → 내 강의실 → 시청 → 편 완료 → 문제 풀이
// 배포할 때마다 index.html·app.js·admin.js·api.js 의 ?v= 값을 같이 올린다 (브라우저가 옛 파일과 새 파일을 섞어 쓰지 않게)
// 주소: #/ (내 강의실) · #/ep/<편> · #/watch/<편>[/<장면>] · #/done/<편>
//       #/quiz (문제 풀이 탭) · #/quiz/<편> (문제) · #/quiz/<편>/result · #/wrong[/<편>[/<문제>]] (틀린 문제)
//       #/admin… (관리자 — js/admin.js)

import { createApi, kstToday, weekdaysBetween } from "./api.js?v=20261207b";
import { icon } from "./icons.js?v=20261207b";
import { createBunnyPlayer, createPracticePlayer } from "./player.js?v=20261207b";
import { applyRanges, sceneAt, doneCount, watchedRatio, fmt, pad2 } from "./progress.js?v=20261207b";
import { CURRICULUM, LECTURE, lecLabel, lecFull } from "./curriculum.js?v=20261207b";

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

function openSheet({ title, dark = false, body, onPick, host = app }) {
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
  host.appendChild(back);
  return close;
}

// 장면 그림 칸: 썸네일 / 문제 장면은 '문제 N' 칸 (정답 노출 금지) / 썸네일 없으면 장면 번호
function tile(sc, extra = "") {
  if (sc.thumbUrl) return `<div class="tile ${extra}"><img src="${esc(sc.thumbUrl)}" alt="" loading="lazy"></div>`;
  // 문제 장면인데 썸네일이 아직 없을 때만: '문제 3'처럼 짧게 (제목 전체는 아래 줄에 있음)
  if (sc.quiz) return `<div class="tile quiz ${extra}"><span class="ph">${esc(String(sc.title || "문제").split(" · ")[0])}</span></div>`;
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
  document.body.classList.toggle("admin", user.role === "admin");
  if (user.role === "admin") {
    const { renderAdmin } = await import("./admin.js?v=20261207b");
    cleanup = await renderAdmin({ api, app, user, esc, toast, go, icon, logo, route: [page, a, b] });
    return;
  }
  if (page === "watch" && a) return renderWatch(a, b ? Number(b) : null);
  if (page === "done" && a) return renderDone(a);
  if (page === "quiz" && a) return b === "result" ? renderQuizResult(a) : renderQuiz({ ep: a });
  if (page === "quiz") return renderQuizHome();
  if (page === "wrong") return renderQuiz({ wrong: true, ep: a || null, startId: b || null });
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
    <div class="login-intro">
    <header>${logo()}</header>
    <h1>컴활 필기 강의실</h1>
    </div>
    <div class="login-panel">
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
      <div>영상에는 <b>내 아이디가 함께 표시</b>돼요. 녹화·공유는 금지예요.</div></section>
    <button class="btn-dark" type="submit" form="loginForm">들어가기</button>
    </div>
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

  let detail = null, ov = null;
  const wide = window.matchMedia("(min-width: 700px)").matches; // 태블릿·PC: '오늘 할 일' 칸을 보여 줌
  await Promise.all([
    sel ? api.loadEpisode(sel.id).then((d) => { detail = d; }, (e) => toast(e.message)) : null,
    wide && !expired ? api.quizOverview().then((o) => { ov = o; }, () => {}) : null,
  ]);

  const today = kstToday();
  const newToday = episodes.filter((e) => e.opensOn === today).length;
  const st = detail?.state;
  const completed = !!st?.completedAt;

  const h1 = expired ? "수강 기간이 끝났어요" : "내 강의실";
  const subParts = [me.className || "컴활 필기"];
  const pace = expired ? "" : paceText(me, episodes, today);
  if (pace) subParts.push(pace);
  else if (newToday && !expired && !me.openAll) subParts.push(`오늘 새로 열린 강의 ${newToday}개`);
  let sub = esc(subParts.join(" · "));
  if (expired) sub = "연장이 필요하면 담당 선생님께 말씀해 주세요.";
  else if (me.daysLeft !== null && me.daysLeft <= 14) sub += ` · <span class="left">${me.daysLeft}일 남음</span>`;

  // 칩: 지금 강 앞 1개 · 지금 · 뒤 2개 + 오늘 새로 열린 강 → 끝에 '전체 N강'
  const selIdx = sel ? episodes.findIndex((e) => e.id === sel.id) : 0;
  const near = episodes.filter((e, i) => (i >= selIdx - 1 && i <= selIdx + 2) || (!me.openAll && e.opensOn === today));
  const lecTotal = Object.values(LECTURE).filter((l) => l.subject === 1).length;
  const chips = near.map((e) => {
    const locked = expired || !e.isOpen;
    return `<button class="chip ${sel && e.id === sel.id ? "on" : ""}" data-ep="${esc(e.id)}" ${locked ? 'data-locked="1"' : ""}>
      ${locked ? icon("lock", { size: 13, width: 2.4, color: "#8A8A86" }) : ""}${lecLabel(e.id)} ${esc(e.title)}</button>`;
  }).join("") + `<button class="chip all" data-chip-all>전체 ${lecTotal}강${icon("chevronRight", { size: 14, color: "#6B6B67" })}</button>`;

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
        <div class="unit">${LECTURE[episode.id] ? `${LECTURE[episode.id].subject}과목 ${LECTURE[episode.id].no}강 · ${esc(LECTURE[episode.id].section)}` : esc(episode.title)}</div>
        <div class="title">${esc(episode.title)}</div>
        <div class="now">${esc(cur.title)}</div>
        <div class="bar">${segs(scenes, st, completed ? 0 : cur.n)}<span class="count">${doneCount(scenes, st)}<span> / ${scenes.length}</span></span></div>
        <div class="resume-go"><span class="resume-cta">${icon("play", { size: 18, color: "#FFFFFF" })}${completed ? "다시 보기" : st.resumeAt ? "이어 보기" : "보기 시작"}</span>
          ${!completed && st.resumeAt ? `<span class="resume-left">남은 영상 약 ${Math.max(1, Math.ceil((episode.duration - st.resumeAt) / 60))}분</span>` : ""}</div>
      </div>
    </a>
    <section class="scenes-sec">
      <div class="sec-head"><h2>이 강의 장면</h2>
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
    main = `<div class="card empty-card">${expired ? "수강 기간이 지나 영상을 볼 수 없어요." : "아직 열린 영상이 없어요."}</div>`;
  }

  const side = epListParts(home, sel?.id, expired);
  app.innerHTML = `<div class="screen home-screen">
    ${topnav("home", me)}
    <header class="home-head">${logo()}
      <div class="head-right">
        <button class="list-btn" data-list aria-label="전체 강의 목록" aria-haspopup="dialog"><span>${icon("list", { size: 17, color: "#121212" })}</span></button>
        <button class="id-pill" data-me>${icon("user", { size: 16, color: "#6B6B67" })}${esc(me.loginId || user.loginId)}</button>
      </div></header>
    <div class="home-body">
      <div class="home-grid">
        <aside class="ep-side" aria-label="전체 강의">
          <div class="side-head"><h2>전체 강의</h2><span>${side.summary}</span></div>
          <div class="side-list">${side.list(true)}</div>
        </aside>
        <section class="home-title"><h1>${h1}</h1><div class="sub">${sub}</div></section>
        <nav class="chips" aria-label="강의 고르기">${chips}</nav>
        ${main}
        ${wide && !expired ? todaySide(home, ov) : ""}
      </div>
    </div>
    ${tabbar("home")}
  </div>`;
  app.querySelector(".ep-side")?.addEventListener("click", (ev) => side.onClick(ev));

  app.querySelectorAll(".chips [data-ep]").forEach((b) => (b.onclick = () => {
    const e = episodes.find((x) => x.id === b.dataset.ep);
    if (b.dataset.locked) return toast(expired ? "수강 기간이 끝났어요." : e.opensOn ? `${monthDay(e.opensOn)}에 열려요.` : "준비 중인 영상이에요.");
    go(`#/ep/${e.id}`);
  }));
  $("[data-list]").onclick = () => openEpisodeList(home, sel?.id, expired);
  const ca = $("[data-chip-all]"); if (ca) ca.onclick = () => openEpisodeList(home, sel?.id, expired);
  bindTabbar(me);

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

// ───────────── 오늘 할 일 칸 (태블릿·PC, 시안 RespHomePC) ─────────────
// 날짜별 반: 오늘 열린 세트(없으면 최근 2세트) · 전부 열기 반: 안 끝낸 편 앞에서부터 2개. 문제 현황은 quizOverview
function todaySide(home, ov) {
  const { me, episodes } = home;
  const today = kstToday();
  const open = episodes.filter((e) => e.isOpen);
  if (!open.length) return "";
  const focus = focusSets(open, me, ov, today);
  const todays = focus.list;
  const ovBy = Object.fromEntries((ov || []).map((o) => [o.episode, o]));
  const day = me.startDate ? weekdaysBetween(me.startDate, today) + 1 : 0;
  const items = [];
  let score = 0;
  for (const e of todays) {
    const o = ovBy[e.id] || { ready: false, total: 0, answered: 0 };
    const vDone = !!e.state?.completedAt;
    const vFrac = vDone ? 1 : e.sceneCount ? Math.min(1, e.doneCount / e.sceneCount) : 0;
    score += vFrac;
    items.push({ done: vDone, now: !vDone, href: `#/watch/${e.id}`, label: `${e.title} 영상`,
      right: vDone ? "" : `${e.doneCount} / ${e.sceneCount || "-"}` });
    if (o.total) {
      const qDone = o.answered >= o.total;
      score += qDone ? 1 : o.ready ? o.answered / o.total : 0;
      items.push({ done: qDone, lock: !o.ready, href: o.ready ? (qDone ? `#/quiz/${e.id}/result` : `#/quiz/${e.id}`) : null,
        label: `${e.title} 문제 ${o.total}개`, right: qDone ? "" : o.ready ? `${o.answered} / ${o.total}` : "영상 다 보면" });
    }
  }
  const total = items.length;
  const doneN = items.filter((x) => x.done).length;
  const firstTodo = items.find((x) => !x.done && !x.lock);
  const row = (x) => {
    const ic = x.done ? `<span class="td-ic done">${icon("check", { size: 12, width: 3, color: "#FFFFFF" })}</span>`
      : x.lock ? `<span class="td-ic lock">${icon("lock", { size: 11, width: 2.4, color: "#8A8A86" })}</span>`
      : `<span class="td-ic ${x === firstTodo ? "now" : ""}"></span>`;
    const inner = `${ic}<span class="td-t">${esc(x.label)}</span>${x.right ? `<span class="td-r">${esc(x.right)}</span>` : ""}`;
    const cls = `td-row ${x.done ? "done" : ""} ${x.lock ? "lock" : ""} ${x === firstTodo ? "now" : ""}`;
    return x.href && !x.done ? `<a class="${cls}" href="${esc(x.href)}">${inner}</a>` : `<div class="${cls}">${inner}</div>`;
  };
  const wrongN = (ov || []).filter((o) => o.ready).reduce((n, o) => n + (o.wrongNow || 0), 0);
  const pct = total ? Math.round((score / total) * 100) : 0;
  const tdTitle = me.openAll ? "다음 할 일" : "오늘 할 일";
  return `<aside class="today-side" aria-label="${tdTitle}">
    <section class="card td-card">
      <div class="td-head"><h2>${tdTitle}</h2><span>${!me.openAll && day > 0 ? `${day}일차` : ""}</span></div>
      <div class="td-bar"><div class="td-track"><span style="width:${pct}%"></span></div><span class="num"><b>${doneN}</b> / ${total}</span></div>
      <div class="td-list">${items.map(row).join("")}</div>
    </section>
    <div class="td-stack">
      <section class="card td-review">${wrongN
        ? `<a class="row-link big" href="#/wrong"><span class="ico warm">${icon("back10", { size: 18, color: "#C2410C" })}</span>
            <span class="nm"><b>틀린 문제 다시 풀기</b><span class="s">지금까지 틀린 문제 ${wrongN}개</span></span>${icon("chevronRight", { size: 16, color: "#8A8A86" })}</a>`
        : `<div class="row-link big off"><span class="ico">${icon("back10", { size: 18, color: "#8A8A86" })}</span>
            <span class="nm"><b>틀린 문제 다시 풀기</b><span class="s">아직 틀린 문제가 없어요</span></span></div>`}</section>
    </div>
  </aside>`;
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

function epSub(e, locked) {
  if (locked) return e.opensOn ? `${monthDay(e.opensOn)} 열려요` : "준비 중";
  if (e.state?.completedAt) return "다 봤어요";
  return `장면 ${e.doneCount} / ${e.sceneCount}`;
}

function epListParts(home, selId, expired) {
  const { episodes } = home;
  const today = kstToday();
  const isLocked = (e) => expired || !e.isOpen;
  const open = episodes.filter((e) => !isLocked(e));
  const total = open.reduce((n, e) => n + e.sceneCount, 0);
  const done = open.reduce((n, e) => n + e.doneCount, 0);
  const summary = expired ? "수강 기간이 끝났어요" : total ? `진도율 <b>${Math.round((done / total) * 100)}%</b>` : "아직 열린 영상이 없어요";

  // 과목 › 섹션 › 강 (목차는 curriculum.js). 아직 안 올린 강은 '준비 중' 줄
  const byId = Object.fromEntries(episodes.map((e) => [e.id, e]));
  const selSec = LECTURE[selId]?.section;
  const mins = (sec) => {
    const eps = sec.lectures.map(([id]) => byId[id]);
    return eps.every((e) => e?.duration) ? ` · ${Math.round(eps.reduce((n, e) => n + e.duration, 0) / 60)}분` : "";
  };
  const secMeta = (sec) => {
    const eps = sec.lectures.map(([id]) => byId[id]).filter(Boolean);
    const opened = eps.filter((e) => !isLocked(e));
    if (!eps.length) return "준비 중";
    if (eps.length === sec.lectures.length && eps.every((e) => e.state?.completedAt)) return "다 봤어요";
    if (!opened.length) {
      const next = eps.map((e) => e.opensOn).filter(Boolean).sort()[0];
      return next && !expired ? `${monthDay(next)} 열려요` : `${sec.lectures.length}강`;
    }
    const done = eps.filter((e) => e.state?.completedAt).length;
    return `${done} / ${sec.lectures.length}강`;
  };
  const row = (id, title, side) => {
    const e = byId[id];
    const no = LECTURE[id].no;
    if (!e) return `<div class="ep-row planned"><span class="dot plan"></span>
      <span class="ep-txt"><span class="t">${no}강 ${esc(title)}</span><span class="s">준비 중</span></span></div>`;
    const locked = isLocked(e);
    const cur = e.id === selId;
    const bar = side && !locked && e.sceneCount && !e.state?.completedAt ? miniSegs(e.doneCount, e.sceneCount) : "";
    const len = e.duration ? ` · ${Math.round(e.duration / 60)}분` : "";
    return `<button class="ep-row ${cur ? "cur" : ""} ${locked ? "locked" : ""}" data-ep="${esc(e.id)}" ${cur ? 'aria-current="true"' : ""}>
      ${epDot(e, locked)}
      <span class="ep-txt"><span class="t">${no}강 ${esc(e.title)}</span><span class="s">${epSub(e, locked)}${locked ? "" : len}</span>${bar}</span>
    </button>`;
  };
  const list = (side) => CURRICULUM.map((subj) => {
    const n = subj.sections.reduce((k, sec) => k + sec.lectures.length, 0);
    if (!n) return `<div class="subj-head muted"><span class="nm">${subj.no}과목 ${esc(subj.name)}</span><span class="meta">준비 중</span></div>`;
    return `<div class="subj-head"><span class="nm">${subj.no}과목 ${esc(subj.name)}</span><span class="meta">${n}강</span></div>
      ${subj.sections.map((sec, i) => {
        const has = sec.lectures.some(([id]) => byId[id]);
        const expanded = sec.name === selSec || (!selSec && i === 0);
        const first = LECTURE[sec.lectures[0][0]].no, last = LECTURE[sec.lectures.at(-1)[0]].no;
        return `${i ? '<div class="unit-line"></div>' : ""}
        <section class="unit">
          <button class="unit-head ${has ? "" : "muted"}" data-unit aria-expanded="${expanded}">
            <span class="code">${esc(sec.name)}<span class="rng">${first === last ? `${first}강` : `${first}~${last}강`}${mins(sec)}</span></span>
            <span class="meta">${secMeta(sec)}</span>
            ${icon("chevronRight", { size: 18, color: expanded ? "#6B6B67" : "#B5B5B0", cls: "chev" })}
          </button>
          <div class="unit-eps" ${expanded ? "" : "hidden"}>${sec.lectures.map(([id, t]) => row(id, t, side)).join("")}</div>
        </section>`;
      }).join("")}`;
  }).join("");
  // 목록 안 누르기: 단원 펼치기/접기, 편 고르기 (onPicked: 고른 뒤 할 일)
  const onClick = (ev, onPicked) => {
    const uh = ev.target.closest("[data-unit]");
    if (uh) {
      const openNow = uh.getAttribute("aria-expanded") !== "true";
      uh.setAttribute("aria-expanded", String(openNow));
      uh.nextElementSibling.hidden = !openNow;
      uh.querySelector(".chev").setAttribute("stroke", openNow ? "#6B6B67" : "#B5B5B0");
      return true;
    }
    const row = ev.target.closest("[data-ep]");
    if (row) {
      const e = episodes.find((x) => x.id === row.dataset.ep);
      if (isLocked(e)) { toast(expired ? "수강 기간이 끝났어요." : e.opensOn ? `${monthDay(e.opensOn)}에 열려요.` : "준비 중인 영상이에요."); return true; }
      onPicked?.();
      if (e.id !== selId) go(`#/ep/${e.id}`);
      return true;
    }
    return false;
  };
  return { summary, list, onClick };
}

function openEpisodeList(home, selId, expired) {
  const { me } = home;
  const { summary, list, onClick } = epListParts(home, selId, expired);

  const back = document.createElement("div");
  back.className = "drawer-back";
  back.innerHTML = `<aside class="drawer" role="dialog" aria-modal="true" aria-label="전체 강의">
    <div class="drawer-head"><h2>전체 강의</h2>
      <button class="icon-btn" data-close aria-label="닫기">${icon("x", { size: 22, color: "#121212" })}</button></div>
    <div class="drawer-sum">${esc(me.className || "컴활 필기")} · ${summary}</div>
    <div class="drawer-list">${list(false)}</div>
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
    onClick(ev, close);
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

  // 가로 영상(16:9) 시청 화면 — 시안: 캔버스 LandWatchPortrait / LandWatchLandscape (2026-12-03 확인)
  // 폰 세로: 위 16:9 영상 + 조작판 + 장면 목차 / 폰 가로(또는 꽉 차게): 영상이 화면 가득, 조작 막대는 눌렀을 때만
  const fsOK = !!(document.fullscreenEnabled || document.webkitFullscreenEnabled);
  // 아이폰 Safari: 웹페이지 전체화면 기능이 없음 → 가로일 때 '넓게 보기'로 홈 화면 추가 안내 (2026-12-03)
  const standalone = navigator.standalone === true || window.matchMedia("(display-mode: standalone)").matches;
  const canHome = !fsOK && !standalone && /iPhone|iPod/.test(navigator.userAgent);
  const marks = scenes.slice(1).map((sc) => `<span class="mark" style="left:${((sc.start / dur) * 100).toFixed(2)}%"></span>`).join("");
  const wm = (i) => `<div class="wm" data-wm="${i}" aria-hidden="true">${esc(user.loginId)}</div>`;

  app.innerHTML = `<div class="watch" id="watch">
    <header class="w-head">
      <div class="row">
        <button class="icon-btn" data-close aria-label="닫기">${icon("x", { size: 22, color: "#F3F2EF" })}</button>
        <div class="mid"><div class="t1">${esc(episode.title)}</div><div class="t2" id="t2"></div></div>
        <span class="w-head-sp"></span>
      </div>
      <div class="w-head-segs" id="topsegs"></div>
    </header>
    <div class="video-box" id="vbox">
      <div class="video-host" id="vh"></div>
      <div class="video-veil" id="veil" aria-hidden="true">${wm(0)}${wm(1)}</div>
      <button class="vb-fill" data-fill aria-label="꽉 차게 보기"><span>${icon("maximize", { size: 18, color: "#F3F2EF" })}</span></button>
    </div>
    <section class="w-panel">
      <div class="w-scene"><span class="no" id="scno"></span><span class="tt" id="sctt"></span></div>
      <div class="scrub-row">
        <span class="tcur" id="tcur">0:00</span>
        <div class="scrub" id="scrub" role="slider" tabindex="0" aria-label="재생 위치" aria-valuemin="0" aria-valuemax="${Math.round(dur)}">
          <div class="reach"></div><div class="fill"></div>${marks}<div class="knob"></div></div>
        <span class="tdur">${fmt(dur)}</span>
      </div>
      <div class="w-side2">
        <button class="pill" data-rate aria-label="재생 속도">1×</button>
        <button class="pill" data-list aria-label="장면 목차">장면 목차</button>
        <button class="icon-btn" data-fill2 aria-label="작게 보기">${icon("minimize", { size: 18, color: "#F3F2EF" })}</button>
      </div>
      <div class="w-ctrls">
        <button class="skip" data-back aria-label="10초 뒤로" title="10초 뒤로 (←)">${icon("back10", { size: 28, width: 1.7 })}<span>10</span></button>
        <button class="bigplay" data-play aria-label="재생" title="재생 · 멈춤 (Space)">${icon("play", { size: 22, color: "#0B0C0C" })}</button>
        <button class="skip" data-fwd aria-label="10초 앞으로" title="10초 앞으로 (→)">${icon("fwd10", { size: 28, width: 1.7 })}<span>10</span></button>
      </div>
      <div class="w-note"><span id="note"></span></div>
    </section>
    <section class="w-list" id="wlist" aria-label="장면 목차"></section>
    <a class="w-quiz" id="wquiz" hidden></a>
  </div>`;

  const el = {
    watch: $("#watch"), vbox: $("#vbox"), list: $("#wlist"),
    veil: $("#veil"), t2: $("#t2"), top: $("#topsegs"), no: $("#scno"), tt: $("#sctt"), cur: $("#tcur"), note: $("#note"),
    scrub: $("#scrub"), fill: $("#scrub .fill"), reach: $("#scrub .reach"), knob: $("#scrub .knob"),
    play: $("[data-play]"), back: $("[data-back]"), fwd: $("[data-fwd]"), rate: $("[data-rate]"),
    fill1: $("[data-fill]"), fill2: $("[data-fill2]"), panel: $(".w-panel"), quiz: $("#wquiz"), head: $(".w-head"),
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
  let land = false, rot = false, desk = false;

  const limit = () => (completed ? dur : maxReached);
  const localState = () => applyRanges(scenes, dur, server, [...pending, ...(cur ? [cur] : [])], t);

  function ui() {
    const shown = dragging ?? t;
    const sc = sceneAt(scenes, shown);
    const ls = localState();
    el.t2.textContent = `${lecFull(episode.id) || episode.title} · 장면 ${pad2(sc.n)} / ${scenes.length}`;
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
    if (completed) el.note.textContent = "";
    el.rate.textContent = `${rate}×`;
    el.rate.setAttribute("aria-label", `재생 속도 ${rate}배`);
    drawList(ls, sc.n);
  }

  // 폰 세로 화면 아래 장면 목차 — 처음 한 번만 통째로 그리고, 그 뒤로는 바뀐 줄의 표시만 고침
  // (예전엔 '본 곳'이 1초마다 늘 때마다 목록 전체를 다시 그려서 썸네일이 깜빡였음, 2026-12-03)
  let listKey = "";
  let rowKeys = [];
  function rowState(s, ls, curN) {
    const now = s.n === curN, done = !!ls.scenes[s.n]?.done, ok = canGo(s);
    const st = now ? `<span class="wl-now">보는 중</span>`
      : done ? `<span class="wl-st ok" aria-label="봄">${icon("check", { size: 12, width: 3, color: "#FFFFFF" })}</span>`
      : ok ? `<span class="wl-st"></span>`
      : `<span class="wl-st lock" aria-label="아직 못 넘어가요">${icon("lock", { size: 11, width: 2.4, color: "#9C9B97" })}</span>`;
    return { key: `${now ? 1 : 0}${done ? 1 : 0}${ok ? 1 : 0}`, cls: `wl-row ${now ? "cur" : ""} ${ok ? "" : "locked"}`, st };
  }
  function drawList(ls, curN) {
    const states = scenes.map((s) => rowState(s, ls, curN));
    const key = `${curN}|${states.map((r) => r.key).join("")}`;
    if (key === listKey) return;
    const curChanged = listKey.split("|")[0] !== String(curN);
    listKey = key;
    const head = `${doneCount(scenes, ls)} / ${scenes.length} 봄`;
    const rows = el.list.querySelectorAll(".wl-row");
    if (rows.length !== scenes.length) {
      el.list.innerHTML = `<div class="wl-head"><h2>장면 목차</h2><span class="wl-count">${head}</span></div>
        <div class="wl-rows">${scenes.map((s, i) => `<button class="${states[i].cls}" data-n="${s.n}">
          ${tile(s, "wl-tile")}<span class="wl-txt"><span class="no">${pad2(s.n)}</span><span class="tt">${esc(s.title)}</span></span>${states[i].st}</button>`).join("")}</div>`;
    } else {
      el.list.querySelector(".wl-count").textContent = head;
      rows.forEach((row, i) => {
        if (rowKeys[i] === states[i].key) return;
        row.className = states[i].cls;
        row.lastElementChild.outerHTML = states[i].st;
      });
    }
    rowKeys = states.map((r) => r.key);
    if (curChanged && !land) el.list.querySelector(".wl-row.cur")?.scrollIntoView({ block: "nearest" });
  }

  function setPlaying(p) {
    playing = p;
    el.play.innerHTML = icon(p ? "pause" : "play", { size: 22, color: "#0B0C0C" });
    el.play.setAttribute("aria-label", p ? "일시정지" : "재생");
    if (land) { if (p) bumpUi(); else showUi(true); }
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
    showUi(true);
    openSheet({
      title: "장면 목차", dark: true, host: el.watch,
      body: sceneListBody(scenes, localState(), curN, canGo, true),
      onPick: (n, close) => {
        const sc = scenes.find((s) => s.n === n);
        if (!canGo(sc)) return toast("앞 장면을 먼저 봐 주세요.");
        close(); seekTo(sc.start);
      },
    });
  }

  // 아이폰 가로 '넓게 보기': 홈 화면에 추가해서 열면 주소창·탭 줄 없이 화면을 다 씀
  function openHomeGuide() {
    showUi(true);
    const c = "#F3F2EF";
    openSheet({
      title: "넓게 보기", dark: true, host: el.watch,
      body: `<div class="hg">
        <p class="hg-lead">아이폰 Safari에서는 주소창을 숨길 수 없어요. <b>홈 화면에 추가</b>해서 열면 주소창 없이 화면을 다 써요.</p>
        <ol class="hg-steps">
          <li><span class="hg-n">1</span><div class="hg-t"><b>공유 버튼</b>을 눌러요<small>안 보이면 ⋯ 를 먼저 눌러요</small></div><span class="hg-ic">${icon("share", { size: 22, color: c })}</span></li>
          <li><span class="hg-n">2</span><div class="hg-t"><b>홈 화면에 추가</b>를 눌러요</div><span class="hg-ic">${icon("squarePlus", { size: 22, color: c })}</span></li>
          <li><span class="hg-n">3</span><div class="hg-t">홈 화면의 <b>강의실</b> 아이콘으로 열어요<small>처음 한 번은 다시 로그인해요</small></div><img class="hg-app" src="assets/icon-180.png" alt=""></li>
        </ol>
      </div>`,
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

  // ── 화면 배치: 세로 / 가로 ──
  // 가로 = 폰을 가로로 돌렸을 때(또는 PC) · 진짜 전체화면 · 아이폰의 '꽉 차게'(화면을 90도 돌려 보여 줌)
  const mqLand = window.matchMedia("(orientation: landscape)");
  const isFs = () => !!(document.fullscreenElement || document.webkitFullscreenElement);
  // PC·태블릿 가로(폭 1024 이상, 높이 560 이상): 영상 + 오른쪽 장면 목차 — 시안 RespWatchPC (2026-12-04)
  const deskFits = () => window.innerWidth >= 1024 && window.innerHeight >= 560;
  let quizAsked = false;
  function layout() {
    const wasLand = land;
    desk = !rot && !isFs() && deskFits();
    land = !desk && (mqLand.matches || rot || isFs());
    if (rot && mqLand.matches) rot = false; // 폰을 실제로 돌리면 돌림 보기는 필요 없음
    el.watch.classList.toggle("land", land);
    el.watch.classList.toggle("desk", desk);
    el.watch.classList.toggle("rot", rot);
    document.body.classList.toggle("watch-land", land);
    if (desk) {
      // 왼쪽 칸 폭과 남은 높이에 맞춰 16:9 상자 크기를 정함 (조작판은 영상 폭에 맞춤)
      el.vbox.style.width = el.vbox.style.height = "";
      const colW = el.watch.clientWidth - el.list.offsetWidth - 56;
      const availH = el.watch.clientHeight - el.head.offsetHeight - el.panel.offsetHeight - 40;
      const w = Math.max(320, Math.min(colW, (availH * 16) / 9));
      el.vbox.style.width = `${Math.round(w)}px`;
      el.vbox.style.height = `${Math.round((w * 9) / 16)}px`;
      el.panel.style.width = `${Math.round(w)}px`;
      if (!quizAsked) { quizAsked = true; fillQuizBox(); }
    } else if (land) {
      // 회전 전 기준 크기로 16:9 상자를 화면 높이(또는 폭)에 맞춤
      const W = el.watch.clientWidth, H = el.watch.clientHeight;
      const w = Math.min(W, (H * 16) / 9);
      el.vbox.style.width = `${Math.round(w)}px`;
      el.vbox.style.height = `${Math.round((w * 9) / 16)}px`;
    } else {
      el.vbox.style.width = el.vbox.style.height = "";
    }
    if (!desk) el.panel.style.width = "";
    el.fill1.hidden = land || desk;
    // 가로 화면 오른쪽 아래 버튼: 전체화면·돌림 보기면 '작게', 전체화면 기능이 있으면 '꽉 차게' (아이폰을 직접 돌린 경우엔 숨김)
    const small = isFs() || rot;
    el.fill2.hidden = !((land && (small || fsOK || canHome)) || (desk && fsOK));
    el.fill2.innerHTML = icon(small ? "minimize" : "maximize", { size: 18, color: "#F3F2EF" });
    el.fill2.setAttribute("aria-label", small ? "작게 보기" : fsOK ? "꽉 차게 보기" : "넓게 보기");
    if (land !== wasLand) { showUi(!playing); listKey = ""; ui(); } // 재생 중이면 3초 뒤 저절로 숨김
  }
  // 가로 화면 조작 막대: 누르면 나오고, 재생 중이면 3초 뒤 사라짐 (일시정지 중에는 계속 보임)
  let uiTimer = null;
  let uiShownAt = 0;
  function showUi(stay) {
    if (el.watch.classList.contains("ui-off")) uiShownAt = performance.now();
    el.watch.classList.remove("ui-off");
    clearTimeout(uiTimer);
    if (!stay) bumpUi();
  }
  function bumpUi() {
    clearTimeout(uiTimer);
    if (land && playing) uiTimer = setTimeout(() => { if (land && playing && !$(".sheet-back", el.watch)) el.watch.classList.add("ui-off"); }, 3000);
  }
  async function enterFill() {
    if (fsOK) {
      const root = document.documentElement;
      try { await (root.requestFullscreen || root.webkitRequestFullscreen).call(root); } catch { /* 거절 */ }
      try { await screen.orientation?.lock?.("landscape"); } catch { /* 지원 안 함 */ }
    } else {
      rot = true; // 아이폰: 전체화면 기능이 없어서 화면을 돌려서 보여 줌 (워터마크 그대로)
    }
    layout();
  }
  async function exitFill() {
    if (isFs()) {
      try { screen.orientation?.unlock?.(); } catch { /* 지원 안 함 */ }
      try { await (document.exitFullscreen || document.webkitExitFullscreen).call(document); } catch { /* 이미 끔 */ }
    }
    rot = false;
    layout();
  }
  // 넓은 화면 장면 목차 아래: 이 편 문제 안내 (영상을 다 보면 열림)
  async function fillQuizBox() {
    try {
      const o = ((await api.quizOverview()) || []).find((x) => x.episode === episode.id);
      if (!o?.total || disposed) return;
      const done = o.answered >= o.total;
      el.quiz.innerHTML = `<span class="wq-ic">${icon(o.ready ? "clipboardCheck" : "lock", { size: 16, color: "#C9C8C4" })}</span>
        <span class="wq-t"><b>이 강의 문제 ${o.total}개</b><span>${done ? `다 풀었어요 · ${o.firstCorrect} / ${o.total} 맞힘` : o.ready ? (o.answered ? `${o.answered} / ${o.total} 풀었어요` : "지금 풀 수 있어요") : "영상을 다 보면 바로 열려요"}</span></span>
        ${o.ready ? icon("chevronRight", { size: 16, color: "#9C9B97" }) : ""}`;
      if (o.ready) el.quiz.href = done ? `#/quiz/${episode.id}/result` : `#/quiz/${episode.id}`;
      else el.quiz.removeAttribute("href");
      el.quiz.hidden = false;
    } catch { /* 안내 없이 */ }
  }
  // 키보드 (PC): Space 재생·멈춤, ← → 10초
  const onKey = (ev) => {
    if (ev.altKey || ev.ctrlKey || ev.metaKey || ev.target.closest?.("input, textarea, #scrub") || $(".sheet-back", el.watch)) return;
    if (ev.key === " " || ev.code === "Space") { if (ev.target.closest?.("button, a")) return; ev.preventDefault(); el.play.click(); }
    else if (ev.key === "ArrowLeft") { ev.preventDefault(); el.back.click(); }
    else if (ev.key === "ArrowRight") { ev.preventDefault(); if (!el.fwd.disabled) el.fwd.click(); }
  };
  document.addEventListener("keydown", onKey);
  const onLayout = () => layout();
  mqLand.addEventListener?.("change", onLayout);
  window.addEventListener("resize", onLayout);
  document.addEventListener("fullscreenchange", onLayout);
  document.addEventListener("webkitfullscreenchange", onLayout);
  // 누르기·마우스 움직임 → 조작 막대 보이기. 단 영상 자체를 누른 건 아래 veil.onclick 이 '보이기/숨기기'를 한 번만 처리
  let pokeWasOff = false;
  const onPoke = (e) => {
    pokeWasOff = el.watch.classList.contains("ui-off");
    if (land && !e.target.closest("#veil")) showUi();
  };
  const onMove = () => { if (land) showUi(); };
  el.watch.addEventListener("pointerdown", onPoke, true);
  el.watch.addEventListener("mousemove", onMove);

  cleanup = async () => {
    disposed = true;
    clearInterval(saveTimer);
    clearTimeout(uiTimer);
    document.removeEventListener("visibilitychange", onHide);
    window.removeEventListener("pagehide", flush);
    mqLand.removeEventListener?.("change", onLayout);
    window.removeEventListener("resize", onLayout);
    document.removeEventListener("fullscreenchange", onLayout);
    document.removeEventListener("webkitfullscreenchange", onLayout);
    document.body.classList.remove("watch-land");
    document.removeEventListener("keydown", onKey);
    try { player?.pause(); } catch { /* 닫힘 */ }
    await Promise.race([flush(), sleep(1500)]);
    player?.destroy();
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    else if (document.webkitFullscreenElement) document.webkitExitFullscreen?.();
  };

  layout();

  ui();

  // 재생기 붙이기
  try {
    if (api.practice) { $("#vh").classList.add("practice"); player = createPracticePlayer($("#vh"), dur, scenes, sceneAt); }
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
  // 영상 누르기: 세로에선 재생/멈춤, 가로에선 조작 막대 보이기/숨기기
  el.veil.onclick = () => {
    if (!land) return toggle();
    // 방금(0.5초 안) 나타난 막대는 숨기지 않음 — 마우스가 움직이며 먼저 띄운 경우
    if (pokeWasOff || performance.now() - uiShownAt < 500) showUi();
    else if (playing) { clearTimeout(uiTimer); el.watch.classList.add("ui-off"); }
  };
  el.back.onclick = () => seekTo(t - 10);
  el.fwd.onclick = () => seekTo(Math.min(t + 10, limit()));
  el.rate.onclick = () => {
    rate = RATES[(RATES.indexOf(rate) + 1) % RATES.length];
    store.set("passup-rate", rate);
    player.setRate(rate); ui();
  };
  $("[data-list]").onclick = openList;
  $("[data-close]").onclick = () => go("#/");
  el.fill1.onclick = enterFill;
  el.fill2.onclick = () => (isFs() || rot ? exitFill() : fsOK ? enterFill() : openHomeGuide());
  el.list.addEventListener("click", (e) => {
    const row = e.target.closest("[data-n]");
    if (!row) return;
    const sc = scenes.find((s) => s.n === Number(row.dataset.n));
    if (!canGo(sc)) return toast("앞 장면을 먼저 봐 주세요.");
    seekTo(sc.start);
  });

  // 재생 막대 끌기: 본 곳까지만
  const posAt = (e) => {
    const r = el.scrub.getBoundingClientRect();
    // 돌림 보기(화면 90도 회전)에서는 재생 막대가 화면 세로 방향으로 놓임
    const f = rot ? (e.clientY - r.top) / r.height : (e.clientX - r.left) / r.width;
    return Math.max(0, Math.min(1, f)) * dur;
  };
  el.scrub.addEventListener("pointerdown", (e) => {
    el.scrub.setPointerCapture(e.pointerId);
    dragging = Math.min(posAt(e), limit()); ui();
  });
  el.scrub.addEventListener("pointermove", (e) => {
    if (dragging === null) return;
    const want = posAt(e);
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

  let nextCard = "";
  if (next) {
    const tag = next.isOpen
      ? `<span class="tag new">${next.opensOn === today ? "새로 열림" : "열림"}</span>`
      : `<span class="tag gray">${next.opensOn ? `${monthDay(next.opensOn)} 열림` : "준비 중"}</span>`;
    nextCard = `<button class="link-card" data-next>
      <span class="sq">${lecLabel(next.id)}</span>
      <div class="body"><div>${tag}</div><div class="nm">${esc(next.title)}</div></div>
      ${icon("chevronRight", { color: "#A3A39F" })}</button>`;
  }

  app.innerHTML = `<div class="screen done-screen">
    <header><button class="icon-btn" data-close aria-label="닫기">${icon("x", { size: 22, color: "#121212" })}</button></header>
    <span class="done-check">${icon("check", { size: 36, width: 3, color: "#FFFFFF" })}</span>
    <h1>${esc(episode.title)} 강의를<br>끝까지 봤어요</h1>
    <div class="unit">${lecFull(episode.id)}${LECTURE[episode.id] ? ` · ${esc(LECTURE[episode.id].section)}` : ""}</div>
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
    <button class="btn-dark" data-quiz>이 강의 문제 풀기${icon("arrowRight", { size: 18, color: "#F4F4F1" })}</button>
    <button class="btn-plain" data-after>${next?.isOpen ? `${lecLabel(next.id)} 이어서 보기` : "강의실로"}</button>
  </div>`;

  $("[data-close]").onclick = () => go(`#/ep/${id}`);
  $("[data-summary]").onclick = () => go(`#/watch/${id}/${last.n}`);
  $("[data-quiz]").onclick = () => go(`#/quiz/${id}`);
  $("[data-after]").onclick = () => go(next?.isOpen ? `#/watch/${next.id}` : `#/ep/${id}`);
  const nb = $("[data-next]");
  if (nb) nb.onclick = () => {
    if (next.isOpen) return go(`#/ep/${next.id}`);
    toast(next.opensOn ? `${monthDay(next.opensOn)}에 열려요.` : "준비 중인 영상이에요.");
  };
}

// ───────────── 아래 탭 (강의실 · 문제 풀이 · 내 정보) ─────────────
function tabbar(on) {
  const t = (key, ic, label, attr) =>
    `<button class="tab ${on === key ? "on" : ""}" ${on === key ? 'aria-current="page"' : ""} ${attr}>${icon(ic, { size: 22 })}${label}</button>`;
  return `<nav class="tabbar" aria-label="메뉴">
    ${t("home", "monitorPlay", "강의실", 'data-tab="#/"')}
    ${t("quiz", "clipboardCheck", "문제 풀이", 'data-tab="#/quiz"')}
    ${t("me", "user", "내 정보", "data-me")}
  </nav>`;
}
// 넓은 화면(1024px~)의 위 메뉴 — 시안 RespHomePC (2026-12-04). 좁은 화면에서는 CSS로 숨김
function topnav(on, me) {
  const t = (key, label, attr) =>
    `<button class="tn-tab ${on === key ? "on" : ""}" ${on === key ? 'aria-current="page"' : ""} ${attr}>${label}</button>`;
  return `<header class="topnav">${logo()}
    <nav aria-label="메뉴">${t("home", "강의실", 'data-tab="#/"')}${t("quiz", "문제 풀이", 'data-tab="#/quiz"')}${t("me", "내 정보", "data-me")}</nav>
    <span class="sp"></span>
    <button class="id-pill" data-me>${icon("user", { size: 16, color: "#6B6B67" })}${esc(me.loginId || user.loginId)}${me.className ? ` · ${esc(me.className)}` : ""}</button>
  </header>`;
}
function bindTabbar(me) {
  app.querySelectorAll("[data-tab]").forEach((b) => (b.onclick = () => { if (!b.classList.contains("on")) go(b.dataset.tab); }));
  app.querySelectorAll("[data-me]").forEach((b) => (b.onclick = () => openInfo(me)));
}

// ───────────── 문제 풀이 (확정 시안: QuizHome / QuizPlay / QuizResult) ─────────────
// 세트 = 영상 1편 + 그 편 문제. 영상을 다 봐야(장면 90%) 문제가 열린다. 채점은 서버.
const nl = (s) => esc(s).replace(/\n/g, "<br>");
const setNo = (episodes, id) => episodes.findIndex((e) => e.id === id) + 1;
const setLabel = (episodes, e) => lecFull(e.id) || esc(e.title);

// 지금 붙잡을 편: 날짜별 반 = 오늘 열린 것(없으면 최근 2개) · 전부 열기 반 = 안 끝낸 편(영상+문제) 앞에서부터 2개
function focusSets(open, me, ov, today) {
  if (me.openAll) {
    const ovBy = Object.fromEntries((ov || []).map((o) => [o.episode, o]));
    const left = open.filter((e) => {
      const o = ovBy[e.id];
      const qDone = !o || !o.total || o.answered >= o.total;
      return !(e.state?.completedAt && qDone);
    });
    return { list: (left.length ? left : open.slice(-2)).slice(0, 2), mode: left.length ? "next" : "done" };
  }
  const t = open.filter((e) => e.opensOn === today);
  return t.length ? { list: t, mode: "today" } : { list: open.slice(-2), mode: "recent" };
}

// 전부 열기 반: 종강일까지 하루 몇 편 보면 되는지 (평일 기준)
function paceText(me, episodes, today) {
  if (!me.openAll || !me.endDate || today > me.endDate) return "";
  const left = episodes.filter((e) => e.isOpen && !e.state?.completedAt).length;
  if (!left) return "영상을 다 봤어요";
  const days = Math.max(1, weekdaysBetween(today, me.endDate) + 1);
  return `하루 ${Math.ceil(left / days)}강씩 보면 ${monthDay(me.endDate)}까지 다 봐요`;
}
const CIRCLED = ["①", "②", "③", "④", "⑤"];

function miniSegs(done, total) {
  return `<div class="mini-segs" aria-hidden="true">${Array.from({ length: total }, (_, i) => `<span class="${i < done ? "on" : ""}"></span>`).join("")}</div>`;
}

async function renderQuizHome() {
  app.innerHTML = `<div class="screen"><div class="loading">불러오는 중…</div></div>`;
  let home, ov;
  try { [home, ov] = await Promise.all([api.loadHome(), api.quizOverview()]); } catch (e) { return renderError(e.message); }
  const { me, episodes } = home;
  const today = kstToday();
  const expired = me.daysLeft !== null && me.daysLeft < 0;
  const ovBy = Object.fromEntries((ov || []).map((o) => [o.episode, o]));
  const open = expired ? [] : episodes.filter((e) => e.isOpen);
  const focus = focusSets(open, me, ov, today);
  const todays = focus.list;
  const recent = focus.mode !== "today";
  const past = open.filter((e) => !todays.includes(e));
  const day = me.startDate ? weekdaysBetween(me.startDate, today) + 1 : 0;
  const wrongN = (ov || []).filter((o) => o.ready).reduce((n, o) => n + (o.wrongNow || 0), 0);

  const card = (e) => {
    const o = ovBy[e.id] || { ready: false, total: 0, answered: 0, firstCorrect: 0 };
    const vDone = !!e.state?.completedAt;
    const qDone = o.total > 0 && o.answered >= o.total;
    const pill = vDone && qDone
      ? `<span class="pill ok">${icon("check", { size: 12, width: 3, color: "#0B5E58" })}완료</span>`
      : `<span class="pill">${vDone || e.state?.resumeAt || e.doneCount ? "진행 중" : "시작 전"}</span>`;
    const video = vDone
      ? `<div class="k">영상</div><div class="v">다 봤어요</div>`
      : `<div class="k">영상</div><div class="v num">${e.doneCount}<span> / ${e.sceneCount || "-"} 장면</span></div>${e.sceneCount ? miniSegs(e.doneCount, e.sceneCount) : ""}`;
    let quiz;
    if (!o.total) quiz = `<div class="k">문제</div><div class="v sm">준비 중이에요</div>`;
    else if (!o.ready) quiz = `<div class="k">${icon("lock", { size: 11, width: 2.6, color: "#6B6B67" })}문제 ${o.total}개</div><div class="v sm">영상을 다 보면 열려요</div>`;
    else if (qDone) quiz = `<div class="k">문제</div><div class="v num">${o.firstCorrect}<span> / ${o.total} 맞힘</span></div>`;
    else quiz = `<div class="k">문제</div><div class="v num">${o.answered}<span> / ${o.total} 풀었어요</span></div>`;
    let btn = "";
    if (!vDone) btn = `<a class="q-btn" href="#/watch/${esc(e.id)}">${icon("play", { size: 16, color: "#F4F4F1" })}영상 ${e.state?.resumeAt || e.doneCount ? "이어서 " : ""}보기</a>`;
    else if (o.total && !qDone) btn = `<a class="q-btn" href="#/quiz/${esc(e.id)}">${icon("clipboardCheck", { size: 17, color: "#F4F4F1" })}문제 ${o.answered ? "이어서 " : ""}풀기</a>`;
    else if (o.total) btn = `<a class="q-btn ghost" href="#/quiz/${esc(e.id)}/result">결과 보기</a>`;
    return `<article class="card set-card">
      <div class="set-top"><span class="set-no">${setLabel(episodes, e)}</span>${pill}</div>
      <h3>${esc(e.title)}</h3>
      <div class="set-grid"><div class="box">${video}</div><div class="box">${quiz}</div></div>
      ${btn}</article>`;
  };

  const pastRows = (me.openAll ? past : past.slice().reverse()).map((e) => {
    const o = ovBy[e.id] || {};
    const vDone = !!e.state?.completedAt;
    const qDone = o.total > 0 && o.answered >= o.total;
    const right = qDone ? `<b class="num">${o.firstCorrect}</b><span class="num"> / ${o.total}</span>`
      : !vDone ? `<span>영상 보기 전</span>` : o.total ? `<span>${o.answered} / ${o.total} 풀었어요</span>` : `<span>문제 준비 중</span>`;
    const href = !vDone ? `#/watch/${e.id}` : qDone ? `#/quiz/${e.id}/result` : o.total ? `#/quiz/${e.id}` : `#/ep/${e.id}`;
    return `<a class="row-link" href="${esc(href)}"><span class="nm"><span class="s">${setLabel(episodes, e)}</span>${esc(e.title)}</span>
      <span class="rt">${right}</span>${icon("chevronRight", { size: 16, color: "#8A8A86" })}</a>`;
  }).join("");

  const title = expired ? "수강 기간이 끝났어요" : !open.length ? "문제 풀이" : me.openAll ? "다음 풀 문제" : recent ? "풀 문제" : "오늘 풀 문제";
  const sub = expired ? "연장이 필요하면 담당 선생님께 말씀해 주세요."
    : me.openAll ? paceText(me, episodes, today) : day > 0 ? `${day}일차` : "";

  app.innerHTML = `<div class="screen quiz-home">
    ${topnav("quiz", me)}
    <header class="home-head">${logo()}
      <button class="id-pill" data-me>${icon("user", { size: 16, color: "#6B6B67" })}${esc(me.loginId || user.loginId)}</button></header>
    <div class="home-body"><div class="wrap">
      <section class="home-title"><h1>${title}</h1>${sub ? `<div class="sub">${esc(sub)}</div>` : ""}</section>
      ${open.length ? `<section class="sets" aria-label="${title}">${todays.map(card).join("")}</section>`
        : `<div class="card empty-card">${expired ? "수강 기간이 지나 문제를 풀 수 없어요." : "아직 열린 영상이 없어요."}</div>`}
      ${past.length ? `<section class="q-sec"><h2>${me.openAll ? "다른 강의" : "지난 강의"}</h2><div class="card list-card">${pastRows}</div></section>` : ""}
      <section class="q-sec"><h2>복습</h2><div class="card list-card">
        ${wrongN ? `<a class="row-link big" href="#/wrong">` : `<div class="row-link big off">`}
          <span class="ico warm">${icon("back10", { size: 18, color: "#C2410C" })}</span>
          <span class="nm"><b>틀린 문제 다시 풀기</b><span class="s">${wrongN ? "지금까지 틀린 문제만 모아서" : "아직 틀린 문제가 없어요"}</span></span>
          ${wrongN ? `<span class="cnt">${wrongN}</span>${icon("chevronRight", { size: 16, color: "#8A8A86" })}</a>` : `</div>`}
        <div class="row-link big off">
          <span class="ico">${icon("calendar", { size: 18, color: "#8A8A86" })}</span>
          <span class="nm"><b>모의고사</b><span class="s">영상이 다 끝난 다음 날부터 열려요</span></span>
          ${icon("lock", { size: 15, width: 2.4, color: "#8A8A86" })}</div>
      </div></section>
    </div></div>
    ${tabbar("quiz")}
  </div>`;
  bindTabbar(me);
}

// 문제 풀기: 편 문제(처음 안 푼 문제부터) 또는 틀린 문제 다시 풀기
async function renderQuiz({ ep = null, wrong = false, startId = null }) {
  app.innerHTML = `<div class="screen"><div class="loading">불러오는 중…</div></div>`;
  let list, home;
  try {
    home = await api.loadHome();
    if (wrong) {
      list = (await api.quizWrong()).filter((q) => !ep || q.episode === ep);
      if (!list.length) { toast("틀린 문제가 없어요."); return go(ep ? `#/quiz/${ep}/result` : "#/quiz"); }
      if (startId) { const k = list.findIndex((q) => q.id === startId); if (k > 0) list = [...list.slice(k), ...list.slice(0, k)]; }
    } else {
      const g = await api.quizGet(ep);
      if (!g.ready) { toast(g.total ? "영상을 다 보면 문제가 열려요." : "이 강의 문제는 준비 중이에요."); return go("#/quiz"); }
      list = g.questions;
      if (!list.length) { toast("이 강의 문제는 준비 중이에요."); return go("#/quiz"); }
    }
  } catch (e) { return renderError(e.message); }

  const eps = home.episodes;
  const epOf = (id) => eps.find((e) => e.id === id) || { id, unit: "", part: "", title: "" };
  // 편 문제: 안 푼 문제부터. 다 풀었으면 결과로
  let i = wrong ? 0 : list.findIndex((q) => !q.my);
  if (i < 0) return go(`#/quiz/${ep}/result`);
  let pick = 0;           // 고른 보기 (1부터, 0 = 아직)
  let shown = null;       // 정답 확인한 뒤의 문제 줄
  let fixed = 0;          // 틀린 문제 모드: 이번에 맞힌 수
  let busy = false;

  const segsHtml = () => `<div class="q-segs" aria-hidden="true">${list.map((q, k) => {
    const m = k === i && shown ? shown.my : q.my;
    const cls = wrong ? (k < i || (k === i && shown) ? (m?.lastCorrect ? "ok" : "miss") : k === i ? "now" : "")
      : m ? (m.lastCorrect ? "ok" : "miss") : k === i ? "now" : "";
    return `<span class="${cls}"></span>`;
  }).join("")}</div>`;

  const draw = () => {
    const q = list[i];
    const e = epOf(q.episode);
    const m = shown?.my;
    const choiceHtml = q.choices.map((c, k) => {
      const no = k + 1;
      let cls = "", tag = "";
      if (m) {
        if (no === m.answer) { cls = "right"; tag = `<span class="tagr">정답</span>`; }
        else if (no === m.last) { cls = "wrong"; tag = `<span class="tagw">내 답</span>`; }
      } else if (no === pick) cls = "picked";
      return `<button class="choice ${cls}" role="radio" aria-checked="${no === (m ? m.last : pick)}" data-c="${no}" ${m ? "disabled" : ""}>
        <span class="no">${no}</span><span class="tx">${esc(c)}</span>${tag}</button>`;
    }).join("");
    const last = i === list.length - 1;
    const foot = m
      ? `<section class="q-feedback ${m.lastCorrect ? "good" : "bad"}" aria-live="polite">
          <div class="fb-head"><span class="fb-ic">${icon(m.lastCorrect ? "check" : "x", { size: 13, width: 3, color: m.lastCorrect ? "#0B5E58" : "#C2410C" })}</span>
            <span>${m.lastCorrect ? "맞았어요" : `아쉬워요 · 정답은 ${CIRCLED[m.answer - 1] || m.answer}`}</span></div>
          ${m.explain ? `<p class="fb-text">${nl(m.explain)}</p>` : ""}
          ${m.tip ? `<p class="fb-tip">${esc(m.tip)}</p>` : ""}
          ${q.sceneN ? `<a class="fb-scene" href="#/watch/${esc(q.episode)}/${q.sceneN}"><span class="fb-thumb" hidden></span>
            <span class="fb-st"><span class="a">${icon("play", { size: 14, color: "#0F766E" })}영상에서 다시 보기</span><span class="b">장면 ${pad2(q.sceneN)}<span class="tm"></span></span></span></a>` : ""}
          <button class="btn-dark sq" data-next>${last ? (wrong ? "다 풀었어요" : "결과 보기") : "다음 문제"}</button></section>`
      : `<div class="q-foot"><button class="btn-dark sq" data-check ${pick ? "" : "disabled"}>정답 확인</button></div>`;
    app.innerHTML = `<div class="screen quiz-screen">
      <header class="q-head">
        <button class="icon-btn" data-close aria-label="닫기">${icon("x", { size: 22, color: "#121212" })}</button>
        <div class="mid"><div class="t1">${wrong ? "틀린 문제 다시 풀기" : setLabel(eps, e)}</div>
          <div class="t2">${wrong ? `${esc(e.title)} · ${lecFull(e.id)}` : `${esc(e.title)} 문제`}</div></div>
        <span class="cnt num">${i + 1}<span> / ${list.length}</span></span>
      </header>
      ${segsHtml()}
      <div class="q-body">
        ${q.level ? `<span class="lv">${esc(q.level)}</span>` : ""}
        <h1 class="q-text">${nl(q.q)}</h1>
        ${q.imgUrl ? `<figure class="q-img"><img src="${esc(q.imgUrl)}" alt="문제 그림"></figure>` : ""}
        ${q.box ? `<div class="q-box">${nl(q.box)}</div>` : ""}
        <div class="choices" role="radiogroup" aria-label="보기">${choiceHtml}</div>
      </div>
      ${foot}
    </div>`;
    $("[data-close]").onclick = () => go(wrong ? (ep ? `#/quiz/${ep}/result` : "#/quiz") : "#/quiz");
    app.querySelectorAll("[data-c]").forEach((b) => (b.onclick = () => { pick = Number(b.dataset.c); draw(); }));
    const chk = $("[data-check]");
    if (chk) chk.onclick = async () => {
      if (!pick || busy) return;
      busy = true; chk.disabled = true; chk.textContent = "채점 중…";
      try {
        shown = await api.quizAnswer(q.id, pick);
        if (wrong && shown.my?.lastCorrect) fixed++;
        list[i] = shown;
      } catch (ex) { toast(ex.message); chk.disabled = false; chk.textContent = "정답 확인"; busy = false; return; }
      busy = false; draw();
      $(".q-feedback")?.scrollIntoView({ block: "nearest" });
      fillSceneThumb(q);
    };
    const nx = $("[data-next]");
    if (nx) nx.onclick = () => {
      if (!wrong) {
        const k = list.findIndex((qq, idx) => idx > i && !qq.my);
        if (k < 0) return go(`#/quiz/${ep}/result`);
        i = k;
      } else {
        if (i >= list.length - 1) {
          toast(`${list.length}문제 중 ${fixed}문제를 맞혔어요.`);
          return go(ep ? `#/quiz/${ep}/result` : "#/quiz");
        }
        i++;
      }
      pick = 0; shown = null; draw();
      app.querySelector(".q-body")?.scrollTo(0, 0);
    };
  };
  // 틀린 내용이 나온 장면 썸네일·시각 (넓은 화면 채점 띠에서 보임). 편 장면은 한 번만 불러옴
  const epScenes = {};
  async function fillSceneThumb(q) {
    if (!q.sceneN || !window.matchMedia("(min-width: 700px)").matches) return;
    try {
      epScenes[q.episode] ||= (await api.loadEpisode(q.episode)).scenes;
      const sc = epScenes[q.episode].find((x) => x.n === q.sceneN);
      const box = $(".fb-thumb"), tm = $(".fb-scene .tm");
      if (!sc || !box || list[i].id !== q.id) return;
      box.innerHTML = tile(sc); box.hidden = false;
      if (tm) tm.textContent = ` · ${fmt(sc.start)}`;
    } catch { /* 썸네일 없이 글자만 */ }
  }
  // 키보드: 1~4 보기 고르기, Enter 정답 확인·다음 문제
  const onKey = (ev) => {
    if (ev.altKey || ev.ctrlKey || ev.metaKey || ev.target.closest?.("input, textarea") || $(".sheet-back")) return;
    const q = list[i];
    const k = Number(ev.key);
    if (!shown && k >= 1 && k <= q.choices.length) { pick = k; draw(); ev.preventDefault(); return; }
    if (ev.key === "Enter") {
      if (ev.target.closest?.("button, a")) return;
      const b = $("[data-next]") || $("[data-check]");
      if (b && !b.disabled) { ev.preventDefault(); b.click(); }
    }
  };
  document.addEventListener("keydown", onKey);
  cleanup = () => document.removeEventListener("keydown", onKey);
  draw();
}

async function renderQuizResult(id) {
  app.innerHTML = `<div class="screen"><div class="loading">불러오는 중…</div></div>`;
  let g, home;
  try { [g, home] = await Promise.all([api.quizGet(id), api.loadHome()]); } catch (e) { return renderError(e.message); }
  if (!g.ready) return go("#/quiz");
  const qs = g.questions;
  const answered = qs.filter((q) => q.my).length;
  if (answered < qs.length) return go(`#/quiz/${id}`);
  const e = home.episodes.find((x) => x.id === id) || { id, unit: "", part: "", title: "" };
  const right = qs.filter((q) => q.my.firstCorrect).length;
  const wrongs = qs.filter((q) => !q.my.lastCorrect);
  const vDone = !!e.state?.completedAt;
  const open = home.episodes.filter((x) => x.isOpen);
  const next = open.find((x) => x.id !== id && !x.state?.completedAt);

  app.innerHTML = `<div class="screen result-screen">
    <header class="q-head"><button class="icon-btn" data-close aria-label="닫기">${icon("x", { size: 22, color: "#121212" })}</button></header>
    <div class="home-body">
      <section class="home-title"><div class="eyebrow-s">${setLabel(home.episodes, e)} ${esc(e.title)}</div><h1>문제를 다 풀었어요</h1></section>
      <section class="card score-card">
        <div class="sc-top">
          <div><div class="k">처음에 맞힌 문제</div><div class="big num">${right}<span> / ${qs.length}</span></div></div>
          <div class="sc-right">${vDone ? `<span class="pill ok">${icon("check", { size: 12, width: 3, color: "#0B5E58" })}완료</span>` : ""}
            <span class="s">영상 ${vDone ? "다 봄" : "보는 중"} · 문제 ${answered}/${qs.length}</span></div>
        </div>
        <div class="q-segs big" aria-hidden="true">${qs.map((q) => `<span class="${q.my.firstCorrect ? "ok" : "miss"}"></span>`).join("")}</div>
      </section>
      <section class="q-sec">
        <div class="sec-row"><h2>${wrongs.length ? "아직 틀린 문제" : "틀린 문제"}</h2><span class="warm-t">${wrongs.length ? `${wrongs.length}개` : "없어요"}</span></div>
        ${wrongs.length ? `<div class="card list-card">${wrongs.map((q) => `
          <a class="row-link" href="#/wrong/${esc(id)}/${esc(q.id)}"><span class="qno num">${pad2(q.n)}</span>
            <span class="nm"><span class="qt">${esc(q.q)}</span></span>${icon("chevronRight", { size: 16, color: "#8A8A86" })}</a>`).join("")}</div>`
          : `<div class="card empty-card">처음에 틀렸던 문제도 다시 풀어서 모두 맞혔어요.</div>`}
      </section>
    </div>
    <div class="result-foot">
      ${wrongs.length ? `<button class="btn-dark sq" data-retry>${icon("back10", { size: 17, color: "#F4F4F1", width: 2.2 })}틀린 ${wrongs.length}문제 다시 풀기</button>` : ""}
      ${next ? `<button class="btn-line" data-nextset>다음 강의 ${esc(next.title)}</button>` : ""}
      <button class="btn-line" data-back>문제 풀이로 돌아가기</button>
    </div>
  </div>`;
  $("[data-close]").onclick = () => go("#/quiz");
  $("[data-back]").onclick = () => go("#/quiz");
  const r = $("[data-retry]"); if (r) r.onclick = () => go(`#/wrong/${id}`);
  const n = $("[data-nextset]"); if (n) n.onclick = () => go(next.state?.resumeAt || next.doneCount ? `#/watch/${next.id}` : `#/ep/${next.id}`);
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
