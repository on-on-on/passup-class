// PASS UP 강의실 — 관리자 화면 (PC 기준, 확정 시안: AdminClass2 / AdminProgress2 / AdminRoster2)
// 주소: #/admin/class/<반> (반·진도표) · #/admin/class/new · #/admin/progress/<반> (현황) · #/admin/roster/<반> (명단·계정) · #/admin/settings (설정)
// 지키는 것: 수강생 이름은 브라우저에서 가운데를 *로 가린 것(김*수)만 서버로 보낸다. 온전한 이름은 안내문 인쇄에만 쓴다. 비밀번호는 만들 때 한 번만 보인다 → 안내문을 다시 뽑으면 비밀번호도 새로 만든다.

import { maskName, kstToday, addDays, addWeekdays, nextWeekday, weekdaysBetween } from "./api.js?v=20261230b";
import { lecLabel, LECTURE } from "./curriculum.js?v=20261230b";
import qrcode from "./qr.js?v=20261230b";

const md = (d) => { if (!d) return "-"; const [, m, dd] = d.split("-").map(Number); return `${m}월 ${dd}일`; };
const WD = ["일", "월", "화", "수", "목", "금", "토"];
const wd = (d) => WD[new Date(d + "T00:00:00Z").getUTCDay()];
const full = (d) => (d ? `${d.slice(0, 4)}. ${Number(d.slice(5, 7))}. ${Number(d.slice(8, 10))}.(${wd(d)})` : "-");
const G1 = `<em class="g1">1급</em>`;   // 1급 전용 강의 · 1급 수강생 표시
const LAST_KEY = "passup-class-admin-class";

export async function renderAdmin(ctx) {
  const { api, app, esc, toast, go, icon, route } = ctx;
  const [, view = "", classId = ""] = route;
  const $ = (s) => app.querySelector(s);
  let disposed = false;

  // 화면을 다시 그려도 방금 띄운 알림은 남긴다
  const paint = (html) => { const t = $(".toast"); app.innerHTML = html; if (t) app.appendChild(t); };
  paint(`<div class="adm"><div class="loading">불러오는 중…</div></div>`);
  let classes, settings;
  try { [classes, settings] = await Promise.all([api.adminClasses(), api.adminSettings()]); } catch (e) { return fail(e); }

  const remembered = (() => { try { return localStorage.getItem(LAST_KEY); } catch { return null; } })();
  const cur = classes.find((c) => c.id === classId) || classes.find((c) => c.id === remembered) || classes[0] || null;
  if (cur) { try { localStorage.setItem(LAST_KEY, cur.id); } catch { /* 저장 불가 */ } }

  // 주소 정리: 반이 하나도 없으면 새 반 만들기, 화면 이름이 없으면 현황
  if (!cur && !(view === "class" && classId === "new") && view !== "settings") { go("#/admin/class/new"); return null; }
  if (view !== "settings" && (!["class", "progress", "roster"].includes(view) || (!classId && cur))) { go(`#/admin/${view === "class" || view === "roster" ? view : "progress"}/${cur.id}`); return null; }

  function fail(e) {
    app.innerHTML = `<div class="adm"><main class="adm-main"><h1>잠시 문제가 생겼어요</h1><p class="adm-sub">${esc(e.message || "다시 시도해 주세요.")}</p>
      <button class="a-btn dark" data-retry>다시 시도</button> <button class="a-btn" data-out>로그아웃</button></main></div>`;
    $("[data-retry]").onclick = () => location.reload();
    $("[data-out]").onclick = async () => { await api.signOut(); go("#/"); };
    return null;
  }

  const nav = (on) => {
    const item = (key, ic, label) => `<a href="#/admin/${key}/${esc(cur ? cur.id : "")}" class="nav-i ${on === key ? "on" : ""}" ${on === key ? 'aria-current="page"' : ""}>${icon(ic, { size: 18 })}${label}</a>`;
    return `<nav class="adm-nav" aria-label="관리자 메뉴">
      <div class="brand">${ctx.logo()}<span class="tag-adm">관리자</span></div>
      ${cur ? item("class", "calendar", "진도표") + item("progress", "chart", "현황") + item("roster", "users", "계정") : ""}
      <div class="nav-h">반</div>
      ${classes.map((c) => `<a class="cls ${cur && c.id === cur.id && !(view === "class" && classId === "new") && on !== "settings" ? "on" : ""}" href="#/admin/${on === "settings" ? "progress" : on}/${esc(c.id)}">
        <span>${esc(c.name)}</span><small>${classState(c)}</small></a>`).join("")}
      <a class="cls-new" href="#/admin/class/new">${icon("plus", { size: 16 })}새 반 만들기</a>
      <div class="grow"></div>
      <a href="#/admin/settings" class="nav-i ${on === "settings" ? "on" : ""}" ${on === "settings" ? 'aria-current="page"' : ""}>${icon("settings", { size: 18 })}설정</a>
      <button class="nav-out" data-logout>${icon("logOut", { size: 18 })}로그아웃</button>
    </nav>`;
  };
  function classState(c) {
    const t = kstToday();
    if (!c.startDate) return "날짜 없음";
    if (t < c.startDate) return "개강 전";
    if (c.endDate && t > c.endDate) return "종강";
    return "진행 중";
  }
  const shell = (on, body) => {
    paint(`<div class="adm">${nav(on)}<main class="adm-main">${body}</main></div>`);
    $("[data-logout]").onclick = async () => { await api.signOut(); go("#/"); };
  };

  if (view === "class") await pageClass();
  else if (view === "progress") await pageProgress();
  else if (view === "settings") pageSettings();
  else await pageRoster();
  return () => { disposed = true; document.getElementById("print-slips")?.remove(); };

  // ───────────── 반 · 진도표 ─────────────
  async function pageClass() {
    const isNew = classId === "new";
    let board = null;
    if (!isNew) { try { board = await api.adminBoard(cur.id); } catch (e) { return fail(e); } }
    if (disposed) return;
    const today = kstToday();
    const c = isNew ? { id: "", name: "", startDate: nextWeekday(today), studyDays: 20, perDay: 2, openAll: false } : board.class;
    const eps = board ? board.episodes : [];
    const dayNo = c.startDate ? weekdaysBetween(c.startDate, today) + 1 : 0;

    const rows = [];
    if (board && c.startDate && !c.openAll) {
      const byDate = {};
      eps.forEach((e, k) => { if (e.opensOn) (byDate[e.opensOn] ||= []).push({ ...e, no: k + 1 }); });
      const lastEp = eps.reduce((m, e) => (e.opensOn && e.opensOn > m ? e.opensOn : m), "");
      const lastDay = lastEp ? weekdaysBetween(c.startDate, lastEp) + 1 : 0;
      const total = Math.max(c.studyDays, lastDay);
      // 마지막 편 뒤 남는 날: 끝의 3일까지만 '복습', 그 앞은 아직 등록 안 된 편 자리
      const reviewFrom = Math.max(lastDay + 1, c.studyDays - 2);
      for (let d = 1; d <= total; d++) {
        const date = addWeekdays(c.startDate, d - 1);
        const sets = byDate[date] || [];
        const st = sets.length ? (d > c.studyDays ? "기간 넘음" : date < today ? "열림" : date === today ? "오늘 열림" : "예약")
          : d >= reviewFrom ? "복습" : "등록 전";
        const prev = rows[rows.length - 1];
        // 아무것도 없는 날(등록 전·복습)이 이어지면 한 줄로
        if (!sets.length && prev && !prev.sets.length && prev.st === st) { prev.dEnd = d; prev.dateEnd = date; prev.today ||= date === today; continue; }
        rows.push({ d, date, sets, st, today: date === today });
      }
    }
    const stCls = { "열림": "ok", "오늘 열림": "today", "예약": "", "복습": "review", "기간 넘음": "warn", "등록 전": "" };
    const table = rows.length ? `<div class="tbl-wrap"><table class="a-tbl">
      <thead><tr><th scope="col" style="width:100px">일차</th><th scope="col" style="width:230px">날짜</th><th scope="col">열리는 세트 (영상 + 문제)</th><th scope="col" style="width:104px">상태</th></tr></thead>
      <tbody>${rows.map((r) => `<tr class="${r.today ? "is-today" : ""}">
        <td class="b num">${r.dEnd ? `${r.d}~${r.dEnd}일차` : `${r.d}일차`}</td><td class="num">${md(r.date)}(${wd(r.date)})${r.dEnd ? ` ~ ${md(r.dateEnd)}(${wd(r.dateEnd)})` : ""}${r.today && !r.dEnd ? " · 오늘" : ""}</td>
        <td><div class="set-chips">${r.sets.length ? r.sets.map((e) => `<span class="sc open"><b class="num">${e.no}</b>${lecLabel(e.id) || esc(e.unit)} ${esc(e.title)}${e.g1 ? G1 : ""}</span>`).join("")
          : r.st === "복습" ? `<span class="sc">요약편 · 틀린 문제 · 모의고사</span>` : `<span class="sc empty">아직 등록 안 된 편</span>`}</div></td>
        <td><span class="st ${stCls[r.st]}">${r.st}</span></td></tr>`).join("")}</tbody></table></div>`
      : board && c.openAll && c.startDate ? `<div class="tbl-wrap"><table class="a-tbl">
      <thead><tr><th scope="col" style="width:76px">순서</th><th scope="col">편 (영상 + 문제)</th><th scope="col" style="width:150px">열리는 날</th><th scope="col" style="width:104px">상태</th></tr></thead>
      <tbody>${eps.map((e, k) => {
        const st = !e.opensOn ? "준비 중" : e.opensOn <= today ? "열림" : "예약";
        return `<tr><td class="b num">${k + 1}</td><td><div class="set-chips"><span class="sc ${e.opensOn ? "open" : "empty"}">${LECTURE[e.id] ? `${LECTURE[e.id].subject}과목 ` : ""}${lecLabel(e.id) || esc(e.unit)} ${esc(e.title)}${e.g1 ? G1 : ""}</span></div></td>
          <td class="num">${e.opensOn ? `${md(e.opensOn)}(${wd(e.opensOn)})` : "-"}</td><td><span class="st ${st === "열림" ? "ok" : ""}">${st}</span></td></tr>`;
      }).join("")}</tbody></table></div>`
      : "";

    // 수강생별 예외 요약
    const exc = board ? board.students.filter((s) => Object.keys(s.overrides || {}).length).map((s) => {
      const items = Object.entries(s.overrides).map(([id, d]) => {
        const k = eps.findIndex((e) => e.id === id);
        const base = eps[k]?.opensOn;
        const diff = base ? (d > base ? weekdaysBetween(base, d) : -weekdaysBetween(d, base)) : 0;
        return { no: k + 1, diff };
      }).sort((a, b) => a.no - b.no);
      const later = items.filter((x) => x.diff > 0), early = items.filter((x) => x.diff < 0);
      const span = (arr) => (arr.length === 1 ? `세트 ${arr[0].no}` : `세트 ${arr[0].no}~${arr[arr.length - 1].no}`);
      const parts = [];
      if (later.length) parts.push(`${span(later)} ${Math.max(...later.map((x) => x.diff))}일 미룸`);
      if (early.length) parts.push(`${span(early)} 먼저 열어 줌`);
      return { s, text: parts.join(" · ") || "날짜 조정됨", early: !later.length };
    }) : [];

    shell("class", `
      <div class="adm-top"><div>
        <h1>${isNew ? "새 반 만들기" : esc(c.name)}</h1>
        ${isNew ? `<p class="adm-sub">반 번호가 아이디 앞자리가 돼요. 2601 → 2601-01</p>` : `<div class="chips-a">
          <span>수강생 ${board.students.length}명</span><span>개강 ${full(c.startDate)}</span>
          ${c.openAll ? `<span>처음부터 전부 열기</span>` : dayNo > 0 && dayNo <= c.studyDays ? `<span class="on">오늘 ${dayNo}일차</span>` : ""}</div>`}
      </div></div>
      <div class="adm-cols">
        <section class="a-card grow3">
          <div class="a-head">
            <div class="a-title"><h2>진도표</h2></div>
            <form class="a-form" data-form novalidate>
              ${isNew ? `<label>반 번호<input name="id" required pattern="[0-9A-Za-z]{2,12}" placeholder="2601" style="width:96px"></label>` : ""}
              <label>반 이름<input name="name" required value="${esc(c.name)}" placeholder="컴활 필기 1월반" style="width:140px"></label>
              <label>개강일<input name="start" type="date" required value="${esc(c.startDate || "")}" style="width:140px"></label>
              <label>필기 기간(일)<input name="days" type="number" min="1" max="120" required value="${c.studyDays}" style="width:84px"></label>
              <label>여는 방식<select name="mode" data-mode style="width:132px">
                <option value="daily" ${c.openAll ? "" : "selected"}>평일마다 나눠서</option>
                <option value="all" ${c.openAll ? "selected" : ""}>처음부터 전부</option></select></label>
              <label data-perday ${c.openAll ? "hidden" : ""}>하루 세트<input name="perDay" type="number" min="1" max="5" required value="${c.perDay}" style="width:70px"></label>
              <button class="a-btn dark" type="submit">${isNew ? "반 만들기" : "저장"}</button>
            </form>
          </div>
          ${table}
        </section>
        ${isNew ? "" : `<aside class="adm-side">
          ${c.openAll ? "" : `<section class="a-card pad">
            <h2>수강생별 예외</h2>
            <div class="exc">${exc.length ? exc.map((x) => `<div class="exc-row">
                <span class="exc-ic ${x.early ? "early" : ""}">${icon(x.early ? "chevronsRight" : "arrowRight", { size: 16, color: x.early ? "#0B5E58" : "#5A5A56" })}</span>
                <div class="nm"><b class="num">${esc(x.s.loginId)}</b><span>${esc(x.text)}</span></div>
                <button class="a-icon" data-clear="${esc(x.s.userId)}" aria-label="${esc(x.s.loginId)} 예외 되돌리기">${icon("undo", { size: 16, color: "#6B6B67" })}</button></div>`).join("")
              : `<div class="exc-empty">지금은 예외가 없어요.</div>`}</div>
            <a class="a-btn dashed" href="#/admin/progress/${esc(c.id)}">+ 현황에서 예외 추가</a>
          </section>`}
          <section class="a-card pad">
            <h2>수강 기간</h2>
            <div class="kv"><span>필기 끝나는 날</span><b class="num">${full(c.endDate)}</b></div>
            <div class="kv"><span>영상 볼 수 있는 날</span><b class="num">계정 만든 날부터 2급 ${settings.accessDays}일 · 1급 ${settings.accessDaysG1}일</b></div>
          </section>
        </aside>`}
      </div>`);

    $("[data-form]").onsubmit = async (e) => {
      e.preventDefault();
      const f = new FormData(e.currentTarget);
      const v = Object.fromEntries(f.entries());
      if (isNew && !/^[0-9A-Za-z]{2,12}$/.test(v.id || "")) return toast("반 번호는 영문·숫자 2~12자로 넣어 주세요.");
      if (!v.name?.trim() || !v.start) return toast("반 이름과 개강일을 넣어 주세요.");
      const btn = e.currentTarget.querySelector("button[type=submit]");
      btn.disabled = true; btn.textContent = "저장 중…";
      try {
        await api.adminSaveClass({ id: isNew ? v.id : c.id, name: v.name.trim(), start: v.start, days: v.days, perDay: v.perDay || c.perDay || 2, openAll: v.mode === "all" });
        toast(isNew ? "반을 만들었어요." : "저장했어요. 진도표를 다시 계산했어요.");
        go(`#/admin/class/${isNew ? v.id : c.id}`);
      } catch (ex) { toast(ex.message); btn.disabled = false; btn.textContent = isNew ? "반 만들기" : "저장"; }
    };
    $("[data-mode]").onchange = (e) => { $("[data-perday]").hidden = e.target.value === "all"; };
    app.querySelectorAll("[data-clear]").forEach((b) => (b.onclick = async () => {
      b.disabled = true;
      try { await api.adminShift(b.dataset.clear, "clear"); toast("반 진도로 되돌렸어요."); go(location.hash); }
      catch (ex) { toast(ex.message); b.disabled = false; }
    }));
  }

  // ───────────── 현황 ─────────────
  async function pageProgress() {
    let board;
    try { board = await api.adminBoard(cur.id); } catch (e) { return fail(e); }
    if (disposed) return;
    const today = kstToday();
    const c = board.class;
    const allEps = board.episodes.map((e, k) => ({ ...e, no: k + 1 }));
    const cols = allEps.filter((e) => e.opensOn && e.opensOn <= today);
    // 전부 열기 반은 '오늘 세트'가 없으니 열린 편 전체로 센다
    const todays = c.openAll ? cols : allEps.filter((e) => e.opensOn === today);
    const cellBy = {};
    board.cells.forEach((x) => { cellBy[x.userId + "|" + x.episode] = x; });
    const dayNo = c.startDate ? weekdaysBetween(c.startDate, today) + 1 : 0;

    const takes = (s, e) => !e.g1 || s.grade === 1;   // 이 수강생이 듣는 강의인지 (1급 전용은 1급만)
    const myDate = (s, e) => s.overrides?.[e.id] || e.opensOn;
    const qDone = (x, e) => x && x.videoDone && (e.questions === 0 || x.answered >= e.questions);
    function cellState(s, e) {
      const x = cellBy[s.userId + "|" + e.id];
      if (!takes(s, e)) return { k: "na", t: "–", title: "1급만 듣는 강의" };
      if (myDate(s, e) > today) return { k: "delay", t: "미룸" };
      if (!x) return { k: "none", t: "시작 전" };
      if (qDone(x, e)) return { k: "done", t: e.questions ? String(x.firstCorrect) : "✓", title: e.questions ? `맞힌 수 ${x.firstCorrect} / ${e.questions}` : "영상 끝" };
      if (x.videoDone) return { k: "quiz", t: x.answered ? `문제 ${x.answered}/${e.questions}` : "문제 전" };
      const pct = e.scenes ? Math.round((x.scenesDone / e.scenes) * 100) : 0;
      return pct > 0 || x.maxReached > 0 ? { k: "part", t: `영상 ${pct}%` } : { k: "none", t: "시작 전" };
    }
    const n = board.students.length;
    const vCount = todays.length ? board.students.filter((s) => todays.every((e) => !takes(s, e) || cellBy[s.userId + "|" + e.id]?.videoDone)).length : null;
    const qCount = todays.length ? board.students.filter((s) => todays.every((e) => !takes(s, e) || qDone(cellBy[s.userId + "|" + e.id], e))).length : null;
    const sumA = board.cells.reduce((m, x) => m + x.answered, 0);
    const sumR = board.cells.reduce((m, x) => m + x.firstCorrect, 0);
    const pctOf = (a, b) => (b ? Math.round((a / b) * 100) : 0);
    const todayLabel = c.openAll ? "열린 편 전체" : todays.length ? `오늘 세트 ${todays.map((e) => e.no).join("·")}` : "오늘 열린 세트 없음";

    let selected = null;
    let mode = "";        // 고른 수강생 칸에 펼친 것: "" · "print"(안내문 다시 인쇄) · "del"(삭제)
    let issued = null;    // 방금 새로 만든 비밀번호 { userId, password } — 다른 수강생을 고르면 지움
    const draw = () => {
      shell("progress", `
        <div class="adm-sub-top">${esc(c.name)}${dayNo > 0 && !c.openAll ? ` · ${dayNo}일차` : ""}</div>
        <h1>현황</h1>
        <section class="sum-cards" aria-label="오늘 요약">
          <div class="a-card sum"><div class="k">${todayLabel} · 영상 다 봄</div>
            <div class="v num">${vCount ?? "-"}<span> / ${n}명</span></div><div class="bar"><span style="width:${pctOf(vCount || 0, n)}%"></span></div></div>
          <div class="a-card sum"><div class="k">${todayLabel} · 문제까지 다 품</div>
            <div class="v num">${qCount ?? "-"}<span> / ${n}명</span></div><div class="bar"><span style="width:${pctOf(qCount || 0, n)}%"></span></div></div>
          <div class="a-card sum"><div class="k">반 평균 정답</div><div class="v num">${sumA ? pctOf(sumR, sumA) : "-"}<span>${sumA ? "%" : ""}</span></div><div class="s">처음 푼 답 기준</div></div>
        </section>
        <div class="adm-cols">
          <section class="a-card grow3">
            <div class="legend">
              <span><i class="lg done"></i>영상 + 문제 끝 (숫자 = 처음에 맞힌 수)</span>
              <span><i class="lg quiz"></i>영상만 끝</span>
              <span><i class="lg none"></i>보는 중 · 시작 전</span>
              ${cols.some((e) => e.g1) ? `<span><i class="lg na"></i>1급만 듣는 강의</span>` : ""}
              ${c.openAll ? "" : `<span><i class="lg delay"></i>미룸</span>`}
            </div>
            ${!n ? `<div class="empty-a">이 반에는 아직 수강생이 없어요. <a href="#/admin/roster/${esc(c.id)}">명단 · 계정</a>에서 만들어 주세요.</div>`
              : `${cols.length ? "" : `<div class="empty-a">아직 열린 세트가 없어요. ${c.startDate ? `${full(c.startDate)}부터 열려요.` : "반 · 진도표에서 개강일을 넣어 주세요."}</div>`}<div class="tbl-wrap"><table class="a-tbl grid">
              <thead><tr><th scope="col" class="idc">아이디 · 이름</th>${cols.map((e) => `<th scope="col" class="cc"><div class="num">세트 ${e.no}</div><small>${c.openAll ? `${LECTURE[e.id] ? `${LECTURE[e.id].subject}과목 ` : ""}${lecLabel(e.id) || esc(e.unit)}` : e.opensOn === today ? "오늘" : `${weekdaysBetween(c.startDate, e.opensOn) + 1}일차`}</small></th>`).join("")}</tr></thead>
              <tbody>${board.students.map((s) => `<tr class="${selected === s.userId ? "sel" : ""}">
                <th scope="row" class="idc"><button class="id-btn num" data-u="${esc(s.userId)}" aria-pressed="${selected === s.userId}"><b>${esc(s.loginId)}</b><span class="nm-g">${s.nameMask ? `<span>${esc(s.nameMask)}</span>` : `<span class="no-nm">이름 없음</span>`}${s.grade === 1 ? G1 : ""}</span></button></th>
                ${cols.map((e) => { const st = cellState(s, e); return `<td><div class="cell ${st.k}" ${st.title ? `title="${esc(st.title)}"` : ""}>${esc(st.t)}</div></td>`; }).join("")}
              </tr>`).join("")}</tbody></table></div>`}
          </section>
          <aside class="adm-side">${panel()}</aside>
        </div>`);
      app.querySelectorAll("[data-u]").forEach((b) => (b.onclick = () => { if (selected !== b.dataset.u) { mode = ""; issued = null; } selected = b.dataset.u; draw(); }));
      bindPanel();
    };

    function panel() {
      const s = board.students.find((x) => x.userId === selected);
      if (!s) return `<section class="a-card pad"><h2>수강생을 골라 주세요</h2><p class="muted">표에서 아이디를 누르세요.</p></section>`;
      const mine = board.cells.filter((x) => x.userId === s.userId);
      const ans = mine.reduce((m, x) => m + x.answered, 0), right = mine.reduce((m, x) => m + x.firstCorrect, 0), wrongNow = mine.reduce((m, x) => m + x.wrongNow, 0);
      const doing = (() => {
        for (const e of cols) {
          const st = cellState(s, e);
          if (st.k === "delay") return `세트 ${e.no}부터 미룸 · ${md(myDate(s, e))} 열림`;
          if (st.k === "part") return `세트 ${e.no} ${st.t}`;
          if (st.k === "quiz") return `세트 ${e.no} ${st.t}`;
          if (st.k === "none") return `세트 ${e.no} 시작 전`;
        }
        return cols.length ? "열린 세트 다 끝냄" : "-";
      })();
      const hasOv = Object.keys(s.overrides || {}).length > 0;
      const last = s.lastWatchedAt ? new Date(s.lastWatchedAt) : null;
      const lastTxt = last ? new Intl.DateTimeFormat("ko-KR", { timeZone: "Asia/Seoul", month: "long", day: "numeric", weekday: "short", hour: "2-digit", minute: "2-digit", hour12: false }).format(last) : "아직 없음";
      return `<section class="a-card pad stu">
        <div class="k">선택한 수강생</div><div class="who num">${esc(s.loginId)}${s.nameMask ? `<span>${esc(s.nameMask)}</span>` : ""}</div>
        <div class="grade-row"><span class="lb" id="gr-lb">급수</span>
          <div class="seg-g" role="group" aria-labelledby="gr-lb">${[2, 1].map((g) => `<button type="button" data-grade="${g}" aria-pressed="${s.grade === g}">${g}급</button>`).join("")}</div></div>
        <form class="nm-form" data-name>
          <label for="nm-in">${s.nameMask ? "이름 바꾸기" : "이름 넣기"}</label>
          <div><input id="nm-in" name="nm" autocomplete="off" maxlength="20" placeholder="홍길동 → 홍*동으로 저장"><button class="a-btn">저장</button></div>
        </form>
        <dl>
          <div><dt>지금 하는 것</dt><dd>${esc(doing)}</dd></div>
          <div><dt>푼 문제 정답</dt><dd class="num">${ans ? `${right} / ${ans} · 틀린 문제 ${wrongNow}` : "아직 없음"}</dd></div>
          <div><dt>마지막으로 본 때</dt><dd class="num">${esc(lastTxt)}</dd></div>
          <div><dt>수강 기간</dt><dd class="num">${s.accessUntil ? `${md(s.accessUntil)}까지` : "제한 없음"}</dd></div>
        </dl>
        <div class="btn-grid">
          ${c.openAll ? "" : `<button class="a-btn" data-act="delay" title="오늘부터 열릴 세트를 이 수강생만 평일 하루씩 뒤로">세트 미루기</button>
          <button class="a-btn" data-act="early" title="다음에 열릴 세트를 오늘 열어 줌">먼저 열기</button>`}
          <button class="a-btn" data-act="extend">기간 +30일</button>
          <button class="a-btn" data-act="reset">비밀번호 초기화</button>
          ${hasOv ? `<button class="a-btn span2" data-act="clear">${icon("undo", { size: 16 })}반 진도로 되돌리기</button>` : ""}
          <button class="a-btn dark span2" data-open="print" aria-expanded="${mode === "print"}">${icon("printer", { size: 16, color: "#F4F4F1" })}안내문 다시 인쇄</button>
        </div>
        ${mode === "print" ? printForm(s) : ""}
        ${issued ? `<div class="pw-out"><div class="k">${esc(s.loginId)} 새 비밀번호 · 이 화면에서 한 번만 보여요</div><div class="pw num">${esc(issued.password)}</div></div>` : ""}
        <div class="del-zone">${mode === "del" ? delForm(s) : `<button class="del-open" data-open="del">이 수강생 삭제</button>`}</div>
      </section>`;
    }
    function printForm(s) {
      const over = s.accessUntil && s.accessUntil < today;
      return `<form class="act-box" data-reprint>
          <p>${issued ? "방금 만든 비밀번호로 인쇄해요." : "비밀번호를 <b>새로 만들어</b> 찍어요. 전에 드린 안내문의 비밀번호는 못 쓰게 돼요."} 학습 기록과 수강 기간은 그대로예요.</p>
          ${over ? `<p class="warn">수강 기간이 ${md(s.accessUntil)}에 끝났어요. 계속 보게 하려면 '기간 +30일'을 먼저 눌러 주세요.</p>` : ""}
          <label for="pr-nm">안내문에 찍을 이름</label>
          <input id="pr-nm" name="nm" autocomplete="off" maxlength="20" placeholder="${s.nameMask ? `비워 두면 ${esc(s.nameMask)}` : "이름을 넣어 주세요"}">
          <div class="two-b"><button class="a-btn" type="button" data-close>닫기</button><button class="a-btn dark" type="submit">${issued ? "인쇄" : "새로 만들고 인쇄"}</button></div>
        </form>`;
    }
    function delForm(s) {
      return `<form class="act-box del" data-del>
          <p><b>${esc(s.loginId)}</b> 계정과 영상 본 기록, 문제 푼 기록이 모두 지워져요. <b>되돌릴 수 없어요.</b></p>
          <label for="del-id">지우려면 아이디를 똑같이 넣어 주세요 (${esc(s.loginId)})</label>
          <input id="del-id" name="confirmId" autocomplete="off" autocapitalize="off" spellcheck="false" maxlength="20">
          <div class="two-b"><button class="a-btn" type="button" data-close>닫기</button><button class="a-btn red" type="submit" disabled>삭제</button></div>
        </form>`;
    }

    function bindPanel() {
      const nf = $("[data-name]");
      if (nf) nf.onsubmit = async (ev) => {
        ev.preventDefault();
        const s = board.students.find((x) => x.userId === selected);
        const mask = maskName(nf.nm.value);
        if (!s || !mask) return toast("이름을 넣어 주세요.");
        const bt = nf.querySelector("button");
        bt.disabled = true;
        try {
          await api.adminSetNames({ [s.loginId]: mask });
          s.nameMask = mask;
          toast(`${s.loginId} 이름을 ${mask}로 저장했어요.`);
          draw();
        } catch (ex) { toast(ex.message); bt.disabled = false; }
      };
      // 급수: 1급으로 바꾸면 1급 강의가 열리고 수강 기간이 1급 일수까지 늘어난다 (이미 더 길면 그대로)
      app.querySelectorAll("[data-grade]").forEach((b) => (b.onclick = async () => {
        const s = board.students.find((x) => x.userId === selected);
        const g = Number(b.dataset.grade);
        if (!s || s.grade === g) return;
        const who = `${s.loginId}${s.nameMask ? ` ${s.nameMask}` : ""}`;
        if (!confirm(g === 1 ? `${who} 님을 1급으로 바꿀까요? 1급 강의가 열리고, 수강 기간이 계정 만든 날부터 ${settings.accessDaysG1}일로 늘어나요.`
          : `${who} 님을 2급으로 바꿀까요? 1급 강의가 안 보이게 돼요. 학습 기록과 수강 기간은 그대로예요.`)) return;
        app.querySelectorAll("[data-grade]").forEach((x) => (x.disabled = true));
        try {
          const r = (await api.adminSetGrades({ [s.loginId]: g }))[s.loginId];
          if (disposed) return;
          s.grade = r.grade; s.accessUntil = r.accessUntil;
          toast(`${s.loginId} 님을 ${g}급으로 바꿨어요.${g === 1 && r.accessUntil ? ` ${md(r.accessUntil)}까지 볼 수 있어요.` : ""}`);
          draw();
        } catch (ex) { toast(ex.message); app.querySelectorAll("[data-grade]").forEach((x) => (x.disabled = false)); }
      }));
      app.querySelectorAll("[data-open]").forEach((b) => (b.onclick = () => {
        mode = mode === b.dataset.open ? "" : b.dataset.open;
        draw();
        $(mode === "print" ? "#pr-nm" : mode === "del" ? "#del-id" : "[data-open]")?.focus({ preventScroll: mode === "" });
      }));
      app.querySelectorAll("[data-close]").forEach((b) => (b.onclick = () => { mode = ""; draw(); }));

      // 안내문 다시 인쇄: 저장된 비밀번호가 없으므로 새로 만들어 찍는다. 방금 만든 것이 있으면 그것으로.
      const rf = $("[data-reprint]");
      if (rf) rf.onsubmit = async (ev) => {
        ev.preventDefault();
        const s = board.students.find((x) => x.userId === selected);
        if (!s) return;
        const name = rf.nm.value.trim() || s.nameMask || "";
        if (!name) { toast("안내문에 찍을 이름을 넣어 주세요."); return rf.nm.focus(); }
        const bt = rf.querySelector("button[type=submit]");
        bt.disabled = true;
        try {
          if (!issued) {
            bt.textContent = "만드는 중…";
            const password = await api.adminResetPassword(s.userId);
            if (disposed) return;
            // 기다리는 사이 다른 수강생을 골랐어도 이미 바뀐 비밀번호는 잃지 않게 그 수강생으로 돌아온다
            selected = s.userId; mode = "print"; issued = { userId: s.userId, password };
            draw();
            const again = $("#pr-nm"); if (again) again.value = name === s.nameMask ? "" : name;
          } else bt.disabled = false;
          printSlips([{ name, loginId: s.loginId, password: issued.password, period: s.accessUntil ? `${ymdDot(s.accessUntil)}까지` : "제한 없음" }]);
        } catch (ex) { toast(ex.message); bt.disabled = false; bt.textContent = "새로 만들고 인쇄"; }
      };

      // 삭제: 아이디를 똑같이 넣어야 눌린다 (서버도 아이디를 한 번 더 대조)
      const df = $("[data-del]");
      if (df) {
        const s = board.students.find((x) => x.userId === selected);
        const bt = df.querySelector("button[type=submit]");
        const same = () => df.confirmId.value.trim().toLowerCase() === s.loginId.toLowerCase();
        df.confirmId.oninput = () => { bt.disabled = !same(); };
        df.onsubmit = async (ev) => {
          ev.preventDefault();
          if (!same()) return;
          bt.disabled = true; bt.textContent = "지우는 중…";
          try { await api.adminDeleteStudent(s.userId, s.loginId); toast(`${s.loginId} 계정을 지웠어요.`); go(location.hash); }
          catch (ex) { toast(ex.message); bt.disabled = false; bt.textContent = "삭제"; }
        };
      }
      app.querySelectorAll("[data-act]").forEach((b) => (b.onclick = async () => {
        const s = board.students.find((x) => x.userId === selected);
        if (!s) return;
        const act = b.dataset.act;
        b.disabled = true;
        try {
          if (act === "reset") {
            if (!confirm(`${s.loginId}의 비밀번호를 새로 만들까요? 지금 비밀번호는 더 이상 쓸 수 없어요.`)) { b.disabled = false; return; }
            const password = await api.adminResetPassword(s.userId);
            if (disposed) return;
            selected = s.userId; issued = { userId: s.userId, password };
            draw();
            return;
          }
          if (act === "extend") { const until = await api.adminExtend(s.userId); toast(`${s.loginId} 수강 기간을 ${md(until)}까지 늘렸어요.`); }
          else { await api.adminShift(s.userId, act); toast(act === "delay" ? `${s.loginId} 세트를 하루 미뤘어요.` : act === "early" ? `${s.loginId} 다음 세트를 오늘 열었어요.` : `${s.loginId}를 반 진도로 되돌렸어요.`); }
          board = await api.adminBoard(cur.id);
          board.cells.forEach((x) => { cellBy[x.userId + "|" + x.episode] = x; });
          draw();
        } catch (ex) { toast(ex.message); b.disabled = false; }
      }));
    }
    draw();
  }

  // ───────────── 명단 · 계정 ─────────────
  async function pageRoster() {
    let board;
    try { board = await api.adminBoard(cur.id); } catch (e) { return fail(e); }
    if (disposed) return;
    const c = board.class;
    let names = [];       // 이 화면(브라우저)에서만
    let grades = [];      // 명단 순서대로 2 또는 1 (비면 2급)
    let made = null;      // [{ name, loginId, password, grade }]
    let madeOn = "";      // 계정 만든 날 (안내문의 볼 수 있는 기간)
    let fileName = "";
    const used = board.students.map((s) => Number(String(s.loginId).split("-")[1]) || 0);
    const startSeq = Math.max(cur.lastSeq || 0, ...used) + 1;   // lastSeq = 지운 계정까지 쳐서 가장 큰 번호 (번호를 다시 쓰지 않음)
    const nextId = (k) => `${c.id}-${String(startSeq + k).padStart(2, "0")}`;

    const draw = () => {
      const step = made ? 3 : names.length ? 2 : 1;
      const rows = made || names.map((nm, k) => ({ name: nm, loginId: nextId(k), password: "", grade: grades[k] || 2 }));
      const n1 = rows.filter((r) => r.grade === 1).length;
      shell("roster", `
        <div class="adm-sub-top">${esc(c.name)}</div>
        <h1>명단 올려서 계정 만들기</h1>
        <ol class="steps">
          <li class="${step > 1 ? "done" : step === 1 ? "now" : ""}" ${step === 1 ? 'aria-current="step"' : ""}>${step > 1 ? icon("check", { size: 13, width: 3 }) : ""}1 명단 넣기</li>
          <li class="${step > 2 ? "done" : step === 2 ? "now" : ""}" ${step === 2 ? 'aria-current="step"' : ""}>${step > 2 ? icon("check", { size: 13, width: 3 }) : ""}2 확인하고 계정 만들기</li>
          <li class="${step === 3 ? "now" : ""}" ${step === 3 ? 'aria-current="step"' : ""}>3 안내문 인쇄</li>
        </ol>
        <div class="adm-cols">
          <section class="a-card grow3">
            ${rows.length ? `<div class="file-head">
                <span class="fi">${icon("fileCheck", { size: 20, color: "#0B5E58" })}</span>
                <div><b>${esc(fileName || "붙여 넣은 명단")}</b><span>${rows.length}명${made ? " · 계정을 만들었어요" : " · 아직 만들지 않았어요"}</span></div>
                ${made ? "" : `<button class="a-btn" data-allg>${n1 === rows.length ? "모두 2급으로" : "모두 1급으로"}</button><button class="a-btn" data-reset>다른 명단 넣기</button>`}
              </div>
              <div class="tbl-wrap"><table class="a-tbl">
                <thead><tr><th scope="col" style="width:56px">번호</th><th scope="col">이름 <span class="thin">(저장은 가운데를 *로 가려서)</span></th><th scope="col">아이디</th><th scope="col" style="width:132px">급수</th><th scope="col">첫 비밀번호</th></tr></thead>
                <tbody class="num">${rows.map((r, k) => `<tr><td class="muted">${k + 1}</td><td>${esc(r.name)} <span class="thin muted">→ ${esc(maskName(r.name))}</span></td><td class="b">${esc(r.loginId)}</td>
                  <td>${made ? `${r.grade}급` : `<div class="seg-g sm" role="group" aria-label="${esc(r.name)} 급수">${[2, 1].map((g) => `<button type="button" data-g="${k}|${g}" aria-pressed="${r.grade === g}">${g}급</button>`).join("")}</div>`}</td>
                  <td class="mono">${r.password ? esc(r.password) : `<span class="muted">만들면 보여요</span>`}</td></tr>`).join("")}</tbody></table></div>`
            : `<div class="drop">
                <h2>명단 넣기</h2>
                <p class="muted">엑셀(.xlsx)이나 CSV 파일을 고르면 이름 칸을 찾아 읽어요. 이름을 한 줄에 한 명씩 붙여 넣어도 돼요.</p>
                <label class="a-btn file">${icon("upload", { size: 16 })}파일 고르기<input type="file" data-file accept=".xlsx,.xls,.csv,.txt" hidden></label>
                <textarea data-paste rows="8" placeholder="이름을 한 줄에 한 명씩 붙여 넣기"></textarea>
                <button class="a-btn dark" data-read>명단 읽기</button>
              </div>`}
          </section>
          <aside class="adm-side">
            <section class="a-card pad">
              <h2>계정 설정</h2>
              <div class="kv"><span>넣을 반</span><b>${esc(c.name)}</b></div>
              <div class="kv"><span>아이디 규칙</span><b class="num">반 번호 + 순번 · ${esc(nextId(0))}부터</b></div>
              ${rows.length ? `<div class="kv"><span>급수</span><b class="num">2급 ${rows.length - n1}명 · 1급 ${n1}명</b></div>` : ""}
              <div class="kv"><span>이 반 계정</span><b class="num">${board.students.length}개</b></div>
              ${made ? `<button class="a-btn dark wide" data-print>${icon("printer", { size: 16, color: "#F4F4F1" })}안내문 인쇄</button>
                <p class="warn-t">비밀번호는 지금 이 화면에서만 보여요. 인쇄하거나 옮겨 적은 뒤 화면을 닫아 주세요. 안내문을 잃어버리면 현황에서 다시 인쇄할 수 있어요.</p>`
              : `<button class="a-btn dark wide" data-make ${names.length ? "" : "disabled"}>계정 ${names.length || ""}개 만들기</button>`}
            </section>
            <section class="a-card pad soft">
              <div class="shield">${icon("shield", { size: 18, color: "#3A3A37" })}<p>서버에는 <b>가운데를 *로 가린 이름</b>(김*수)만 아이디와 함께 저장해요. 온전한 이름은 안내문 인쇄에만 쓰고 저장하지 않아요.</p></div>
            </section>
          </aside>
        </div>`);
      bind();
    };

    function setNames(list, from) {
      names = list.map((x) => String(x).trim()).filter(Boolean).slice(0, 200);
      fileName = from; grades = [];
      if (!names.length) return toast("이름을 찾지 못했어요. 한 줄에 한 명씩 붙여 넣어 주세요.");
      draw();
    }

    function bind() {
      const file = $("[data-file]");
      if (file) file.onchange = async () => {
        const f = file.files[0];
        if (!f) return;
        try { setNames(await readNames(f), f.name); } catch (ex) { console.error(ex); toast("파일을 읽지 못했어요. 이름을 붙여 넣어 주세요."); }
      };
      const rd = $("[data-read]");
      if (rd) rd.onclick = () => setNames($("[data-paste]").value.split(/\r?\n/), "");
      const rs = $("[data-reset]");
      if (rs) rs.onclick = () => { names = []; grades = []; fileName = ""; draw(); };
      app.querySelectorAll("[data-g]").forEach((b) => (b.onclick = () => { const [k, g] = b.dataset.g.split("|").map(Number); grades[k] = g; draw(); $(`[data-g="${k}|${g}"]`)?.focus({ preventScroll: true }); }));
      const ag = $("[data-allg]");
      if (ag) ag.onclick = () => { const to = names.every((_, k) => grades[k] === 1) ? 2 : 1; grades = names.map(() => to); draw(); };
      const mk = $("[data-make]");
      if (mk) mk.onclick = async () => {
        if (!names.length) return;
        const g1n = names.filter((_, k) => grades[k] === 1).length;
        if (!confirm(`${c.name}에 계정 ${names.length}개를 만들까요? (${nextId(0)} ~ ${nextId(names.length - 1)} · 2급 ${names.length - g1n}명 · 1급 ${g1n}명)`)) return;
        mk.disabled = true; mk.textContent = "만드는 중…";
        try {
          const acc = await api.adminCreateAccounts(c.id, names.length);
          madeOn = kstToday();
          made = acc.map((a, k) => ({ name: names[k] || "", loginId: a.loginId, password: a.password, grade: 2 }));
          toast(`계정 ${made.length}개를 만들었어요.`);
          draw();
          // 이름 저장이 안 돼도 비밀번호 화면은 그대로 둔다 (비밀번호는 여기서만 보임)
          try { await api.adminSetNames(Object.fromEntries(made.filter((r) => maskName(r.name)).map((r) => [r.loginId, maskName(r.name)]))); }
          catch (ex) { console.error(ex); toast("계정은 만들었는데 이름은 저장하지 못했어요. 현황에서 아이디를 눌러 넣어 주세요."); }
          // 1급은 계정을 만든 뒤에 바꾼다. 저장된 사람만 1급으로 표시하고 안내문 기간도 1급으로 찍는다
          const want = made.filter((r, k) => grades[k] === 1);
          if (want.length) {
            try { const got = await api.adminSetGrades(Object.fromEntries(want.map((r) => [r.loginId, 1]))); want.forEach((r) => { if (got[r.loginId]?.grade === 1) r.grade = 1; }); }
            catch (ex) { console.error(ex); toast("계정은 만들었는데 1급은 저장하지 못했어요. 현황에서 아이디를 눌러 1급으로 바꿔 주세요."); }
            if (!disposed) draw();
          }
        } catch (ex) { toast(ex.message); mk.disabled = false; mk.textContent = `계정 ${names.length}개 만들기`; }
      };
      const pr = $("[data-print]");
      if (pr) pr.onclick = () => { printSlips(made.map((r) => ({ ...r, period: periodOf(madeOn, r.grade === 1 ? settings.accessDaysG1 : settings.accessDays) }))); };
    }

    draw();
  }

  // 안내문 인쇄 (새 계정 · 다시 인쇄 공통): [{ name, loginId, password, period }]
  function printSlips(list) {
    document.getElementById("print-slips")?.remove();
    const host = document.createElement("div");
    host.id = "print-slips";
    host.innerHTML = list.map((r) => `<div class="slip">${slipInner({ name: r.name, loginId: r.loginId, password: r.password, period: r.period, s: settings, esc })}</div>`).join("");
    document.body.appendChild(host);
    window.print();
  }

  // ───────────── 설정 (안내문 CBT 칸 · 수강 일수) ─────────────
  function pageSettings() {
    const today = kstToday();
    const sample = (s) => slipInner({ name: "○○○", loginId: `${cur ? cur.id : "2601"}-01`, password: "••••••••", period: periodOf(today, s.accessDays), s, esc, mark: true });
    shell("settings", `
      <div class="adm-top"><div><h1>설정</h1><p class="adm-sub">여기서 한 번 바꾸면 안내문과 새 계정에 바로 적용돼요.</p></div></div>
      <div class="adm-cols">
        <section class="set-main">
          <div class="a-card pad">
            <h2>필기 CBT 안내</h2>
            <p class="adm-sub">수강생 안내문 아래 칸에 들어가는 주소와 입장코드예요.</p>
            <form class="a-form set-form" data-cbt>
              <label>CBT 주소<input name="cbtSite" required maxlength="100" value="${esc(settings.cbtSite)}" style="width:240px" autocomplete="off" spellcheck="false"></label>
              <label>입장코드<input name="cbtCode" required maxlength="20" value="${esc(settings.cbtCode)}" class="num" style="width:120px" autocomplete="off" spellcheck="false"></label>
              <button class="a-btn dark" type="submit">저장</button>
            </form>
            <div class="set-note">CBT 사이트의 입장코드를 먼저 바꾼 다음, 여기에 같은 값을 넣어 주세요. 여기서 바꿔도 CBT 사이트의 코드는 바뀌지 않아요.</div>
          </div>
          <div class="a-card pad">
            <h2>수강 기간</h2>
            <p class="adm-sub">계정을 만든 날을 1일째로 세요.</p>
            <form class="a-form set-form" data-days>
              <label>2급<span class="unit"><input name="accessDays" type="number" min="1" max="366" required value="${esc(settings.accessDays)}" class="num" style="width:80px">일</span></label>
              <label>1급<span class="unit"><input name="accessDaysG1" type="number" min="1" max="366" required value="${esc(settings.accessDaysG1)}" class="num" style="width:80px">일</span></label>
              <button class="a-btn dark" type="submit">저장</button>
            </form>
            <div class="kv set-kv"><span>오늘 만들면 · 2급</span><b class="num" data-period>${periodOf(today, settings.accessDays)}</b></div>
            <div class="kv set-kv"><span>오늘 만들면 · 1급</span><b class="num" data-period1>${periodOf(today, settings.accessDaysG1)}</b></div>
            <div class="set-note">새로 만드는 계정부터 적용돼요. 이미 만든 계정의 기간은 그대로이고, 늘리려면 현황에서 수강생별로 늘려 주세요.</div>
          </div>
        </section>
        <aside class="adm-side">
          <section class="a-card pad">
            <h2>안내문에 이렇게 나가요</h2>
            <p class="adm-sub">계정 화면에서 인쇄하는 쪽지예요. 인강과 CBT가 한 장에 같이 나가요.</p>
            <div class="slip pvslip" data-preview>${sample(settings)}</div>
            <div class="pv-legend"><mark></mark>이 화면에서 정한 값이 들어가는 자리</div>
          </section>
        </aside>
      </div>`);

    // 넣는 중에도 미리 보기가 따라오게 (저장 전에는 화면에서만)
    const draft = () => {
      const site = $("[name=cbtSite]").value.trim().toLowerCase(), code = $("[name=cbtCode]").value.trim(), days = Number($("[name=accessDays]").value), days1 = Number($("[name=accessDaysG1]").value);
      return { cbtSite: SITE_RE.test(site) ? site : settings.cbtSite, cbtCode: CODE_RE.test(code) ? code : settings.cbtCode, accessDays: days >= 1 && days <= 366 ? Math.floor(days) : settings.accessDays,
        accessDaysG1: days1 >= 1 && days1 <= 366 ? Math.floor(days1) : settings.accessDaysG1 };
    };
    const refresh = () => { const d = draft(); $("[data-preview]").innerHTML = sample(d); $("[data-period]").textContent = periodOf(today, d.accessDays); $("[data-period1]").textContent = periodOf(today, d.accessDaysG1); };
    app.querySelectorAll(".set-form input").forEach((i) => (i.oninput = refresh));

    const submit = (form, read) => (form.onsubmit = async (e) => {
      e.preventDefault();
      let v; try { v = read(); } catch (ex) { return toast(ex.message); }
      const btn = form.querySelector("button[type=submit]");
      btn.disabled = true; btn.textContent = "저장 중…";
      try { settings = await api.adminSaveSettings(v); toast("저장했어요."); refresh(); }
      catch (ex) { toast(ex.message); }
      btn.disabled = false; btn.textContent = "저장";
    });
    submit($("[data-cbt]"), () => {
      const cbtSite = $("[name=cbtSite]").value.trim().toLowerCase(), cbtCode = $("[name=cbtCode]").value.trim();
      if (!SITE_RE.test(cbtSite)) throw new Error("CBT 주소는 com.example.co.kr 처럼 주소만 넣어 주세요.");
      if (!CODE_RE.test(cbtCode)) throw new Error("입장코드는 영문·숫자 4~20자로 넣어 주세요.");
      return { cbtSite, cbtCode };
    });
    submit($("[data-days]"), () => {
      const accessDays = Number($("[name=accessDays]").value), accessDaysG1 = Number($("[name=accessDaysG1]").value);
      if (![accessDays, accessDaysG1].every((d) => Number.isInteger(d) && d >= 1 && d <= 366)) throw new Error("수강 기간은 1~366일로 넣어 주세요.");
      return { accessDays, accessDaysG1 };
    });
  }
}

// ───────────── 안내문 쪽지 (인쇄 · 설정 화면 미리 보기 공통) ─────────────
// 설정 값(CBT 주소 · 입장코드 · 수강 일수)은 서버 설정에서 읽는다 — 이 파일에 적지 않는다.
const SITE_RE = /^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/;
const CODE_RE = /^[0-9A-Za-z]{4,20}$/;
const ymdDot = (d) => { const [y, m, dd] = d.split("-").map(Number); return `${y}. ${m}. ${dd}.`; };
const periodOf = (from, days) => `${ymdDot(from)} ~ ${ymdDot(addDays(from, days - 1))}`;
// QR 그림(SVG): 찍으면 코드 입력 없이 바로 입장하는 주소
function qrSvg(text) {
  const q = qrcode(0, "M"); q.addData(text); q.make();
  const n = q.getModuleCount(); let d = "";
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    if (!q.isDark(y, x)) continue;
    let w = 1; while (x + w < n && q.isDark(y, x + w)) w++;
    d += `M${x} ${y + 0.5}h${w}`; x += w - 1;
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n} ${n}" class="qr" shape-rendering="crispEdges"><path stroke="#000" d="${d}"/></svg>`;
}
function slipInner({ name, loginId, password, period, s, esc, mark = false }) {
  const site = location.host || "class.oncoding.co.kr";
  const m = (x) => (mark ? `<mark>${x}</mark>` : x);
  return `<div class="top"><img src="assets/logo.png" alt="PASS UP"><span>${esc(name)} 님</span></div>
        <div class="addr"><div><div class="ttl">컴퓨터활용능력 필기 인강</div><div class="url">${esc(site)}</div>
          <div class="two"><div><div class="k">아이디</div><div class="v">${esc(loginId)}</div></div>
            <div><div class="k">비밀번호</div><div class="v mono">${esc(password)}</div></div></div></div>${SITE_QR}</div>
        <div class="per"><span class="k">볼 수 있는 기간</span>${m(period)}</div>
        <div class="addr cbt"><div><div class="ttl">컴퓨터활용능력 필기 CBT</div><div class="url">${m(esc(s.cbtSite))}</div>
          <div class="k">입장코드</div><div class="v">${m(esc(s.cbtCode))}</div></div><span class="${mark ? "qr-mark" : "qr-wrap"}">${qrSvg(`https://${s.cbtSite}/?code=${encodeURIComponent(s.cbtCode)}`)}</span></div>
        <div class="foot">영상에 아이디가 표시돼요. 녹화·공유는 하지 말아 주세요. 비밀번호를 잊으면 담당 선생님께 말씀해 주세요.</div>`;
}

// 안내문 QR = https://class.oncoding.co.kr (인쇄 때 늦게 뜨지 않게 그림을 직접 넣음)
const SITE_QR = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 29 29" class="qr"><path stroke="#000" d="M0 0.5h7m3 0h5m7 0h7m-29 1h1m5 0h1m3 0h2m3 0h2m1 0h2m2 0h1m5 0h1m-29 1h1m1 0h3m1 0h1m1 0h1m3 0h2m3 0h3m2 0h1m1 0h3m1 0h1m-29 1h1m1 0h3m1 0h1m2 0h2m3 0h2m2 0h2m2 0h1m1 0h3m1 0h1m-29 1h1m1 0h3m1 0h1m1 0h1m1 0h1m3 0h1m7 0h1m1 0h3m1 0h1m-29 1h1m5 0h1m1 0h1m1 0h2m2 0h7m1 0h1m5 0h1m-29 1h7m1 0h1m1 0h1m1 0h1m1 0h1m1 0h1m1 0h1m1 0h1m1 0h7m-18 1h1m1 0h2m2 0h1m2 0h1m-20 1h1m2 0h1m1 0h1m1 0h1m2 0h1m1 0h3m2 0h1m1 0h2m1 0h2m1 0h1m-27 1h2m1 0h3m2 0h3m4 0h2m1 0h1m3 0h1m1 0h1m2 0h2m-28 1h2m2 0h3m2 0h7m4 0h1m2 0h3m1 0h1m-29 1h1m1 0h2m7 0h1m5 0h5m3 0h1m1 0h2m-25 1h6m1 0h1m4 0h2m2 0h1m2 0h1m1 0h1m2 0h1m-26 1h2m2 0h3m2 0h1m9 0h1m1 0h1m1 0h1m1 0h1m-29 1h1m2 0h2m1 0h1m1 0h2m1 0h1m1 0h1m2 0h2m2 0h1m3 0h1m3 0h1m-29 1h1m1 0h3m2 0h1m3 0h2m1 0h1m2 0h1m1 0h1m1 0h1m1 0h1m1 0h1m-26 1h1m3 0h1m1 0h6m2 0h2m2 0h4m-22 1h2m1 0h1m4 0h2m2 0h2m2 0h1m1 0h1m1 0h1m1 0h3m1 0h1m1 0h1m-23 1h1m2 0h3m4 0h1m3 0h1m2 0h2m3 0h1m-27 1h1m2 0h1m1 0h2m2 0h1m1 0h1m3 0h4m3 0h2m1 0h2m-29 1h2m1 0h6m1 0h4m1 0h1m1 0h2m1 0h6m1 0h2m-21 1h1m1 0h1m3 0h7m3 0h1m1 0h1m1 0h1m-29 1h7m3 0h2m1 0h3m2 0h3m1 0h1m1 0h1m3 0h1m-29 1h1m5 0h1m2 0h3m2 0h1m4 0h2m3 0h2m1 0h1m-28 1h1m1 0h3m1 0h1m1 0h3m1 0h5m2 0h6m2 0h2m-29 1h1m1 0h3m1 0h1m3 0h1m3 0h1m2 0h2m4 0h1m1 0h1m1 0h1m-28 1h1m1 0h3m1 0h1m2 0h4m1 0h2m2 0h4m3 0h1m1 0h2m-29 1h1m5 0h1m1 0h1m2 0h2m2 0h3m2 0h4m1 0h1m1 0h2m-29 1h7m3 0h4m3 0h1m2 0h3m1 0h2m1 0h1"/></svg>`;

// 엑셀·CSV·텍스트에서 이름 칸 찾기: 머리글이 이름·성명·수강생·훈련생이면 그 칸, 없으면 한글 이름이 가장 많은 칸
async function readNames(file) {
  const ext = file.name.split(".").pop().toLowerCase();
  let rows;
  if (ext === "xlsx" || ext === "xls") {
    const XLSX = await import("https://cdn.jsdelivr.net/npm/xlsx@0.18.5/+esm");
    const wb = XLSX.read(await file.arrayBuffer(), { type: "array" });
    rows = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: false, defval: "" });
  } else {
    const text = await file.text();
    rows = text.split(/\r?\n/).map((l) => (ext === "csv" ? l.split(",").map((x) => x.replace(/^"|"$/g, "")) : [l]));
  }
  rows = rows.filter((r) => r.some((x) => String(x).trim()));
  if (!rows.length) return [];
  const isName = (v) => /^[가-힣]{2,5}$/.test(String(v).trim());
  let col = -1, start = 0;
  for (let h = 0; h < Math.min(5, rows.length) && col < 0; h++) {
    const k = rows[h].findIndex((v) => /^(이름|성명|수강생|훈련생)/.test(String(v).trim()));
    if (k >= 0) { col = k; start = h + 1; }
  }
  if (col < 0) {
    const width = Math.max(...rows.map((r) => r.length));
    let best = 0;
    for (let k = 0; k < width; k++) {
      const cnt = rows.filter((r) => isName(r[k] || "")).length;
      if (cnt > best) { best = cnt; col = k; }
    }
    if (col < 0) return [];
  }
  return rows.slice(start).map((r) => String(r[col] || "").trim()).filter(Boolean);
}
