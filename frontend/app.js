const CODE_TEMPLATES = {
  cpp17: `#include <bits/stdc++.h>
using namespace std;

int main() {
    ios::sync_with_stdio(false);
    cin.tie(nullptr);

    return 0;
}
`,
  python3: `import sys

def solve():
    data = sys.stdin.read().split()
    if not data:
        return

if __name__ == "__main__":
    solve()
`,
};

const state = {
  token: localStorage.getItem("liteoj_token") || "",
  user: null,
  authPolicy: { allow_register: false, allow_guest: true, solution_after_ac_only: false },
  authMode: "login",
  currentView: "problems",
  currentProblem: null,
  activeList: null,
  cachedProblemSubs: [],
  lastDetailCode: "",
};

function esc(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function isTeacherUser() {
  if (state.user && (state.user.role === "teacher" || state.user.role === "admin")) {
    return true;
  }
  return Boolean(localStorage.getItem("liteoj_ops_token"));
}

function renderLatexExpr(tex) {
  let t = esc(tex.trim());
  t = t
    .replace(/\\le\b|\\leq\b/g, "≤")
    .replace(/\\ge\b|\\geq\b/g, "≥")
    .replace(/\\ne\b|\\neq\b/g, "≠")
    .replace(/\\times\b/g, "×")
    .replace(/\\cdot\b/g, "·")
    .replace(/\\dots\b|\\ldots\b|\\cdots\b/g, "…")
    .replace(/\\bmod\b/g, " mod ")
    .replace(/\\infty\b/g, "∞")
    .replace(/\\log\b/g, "log")
    .replace(/\\max\b/g, "max")
    .replace(/\\min\b/g, "min")
    .replace(/\^\{([^}]+)\}/g, "<sup>$1</sup>")
    .replace(/\^([0-9a-zA-Z+-])/g, "<sup>$1</sup>")
    .replace(/_\{([^}]+)\}/g, "<sub>$1</sub>")
    .replace(/_([0-9a-zA-Z])/g, "<sub>$1</sub>");
  return t;
}

function renderMarkdown(md) {
  if (!md) return "";
  const codeBlocks = [];
  let text = String(md).replace(/```([a-zA-Z0-9_+-]*)\n([\s\S]*?)```/g, (_, lang, code) => {
    const idx = codeBlocks.length;
    codeBlocks.push(`<pre><code class="lang-${esc(lang)}">${esc(code.replace(/\n$/, ""))}</code></pre>`);
    return `@@CODEBLOCK_${idx}@@`;
  });

  const mathBlocks = [];
  text = text.replace(/\$\$([\s\S]*?)\$\$/g, (_, expr) => {
    const idx = mathBlocks.length;
    mathBlocks.push(`<div class="math-block">${renderLatexExpr(expr)}</div>`);
    return `@@MATHBLOCK_${idx}@@`;
  });

  const lines = text.split("\n");
  const out = [];
  for (const raw of lines) {
    const line = raw.trimEnd();
    if (!line.trim()) continue;
    if (/^@@(CODEBLOCK|MATHBLOCK)_\d+@@$/.test(line.trim())) {
      out.push(line.trim());
      continue;
    }
    if (line.startsWith("### ")) {
      out.push(`<h3>${formatInline(line.slice(4))}</h3>`);
    } else if (line.startsWith("## ")) {
      out.push(`<h3>${formatInline(line.slice(3))}</h3>`);
    } else if (line.startsWith("- ")) {
      out.push(`<p>• ${formatInline(line.slice(2))}</p>`);
    } else {
      out.push(`<p>${formatInline(line)}</p>`);
    }
  }

  let html = out.join("\n");
  html = html.replace(/@@MATHBLOCK_(\d+)@@/g, (_, i) => mathBlocks[Number(i)]);
  html = html.replace(/@@CODEBLOCK_(\d+)@@/g, (_, i) => codeBlocks[Number(i)]);
  return html;
}

function formatInline(s) {
  const inlineCodes = [];
  let t = s.replace(/`([^`]+)`/g, (_, c) => {
    const idx = inlineCodes.length;
    inlineCodes.push(`<code>${esc(c)}</code>`);
    return `@@INCODE_${idx}@@`;
  });
  const inlineMaths = [];
  t = t.replace(/\$([^$]+)\$/g, (_, m) => {
    const idx = inlineMaths.length;
    inlineMaths.push(`<span class="math-inline">${renderLatexExpr(m)}</span>`);
    return `@@INMATH_${idx}@@`;
  });
  t = esc(t);
  t = t.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  t = t.replace(/@@INMATH_(\d+)@@/g, (_, i) => inlineMaths[Number(i)]);
  t = t.replace(/@@INCODE_(\d+)@@/g, (_, i) => inlineCodes[Number(i)]);
  return t;
}

async function apiFetch(path, opts = {}) {
  const headers = Object.assign({ "Content-Type": "application/json" }, opts.headers || {});
  if (state.token) {
    headers["Authorization"] = `Bearer ${state.token}`;
  }
  const opsTok = localStorage.getItem("liteoj_ops_token");
  if (opsTok) {
    headers["X-Ops-Token"] = opsTok;
  }
  const resp = await fetch(path, Object.assign({}, opts, { headers }));
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    throw new Error(data.detail || `请求失败 (${resp.status})`);
  }
  return data;
}

function diffBadgeClass(diff) {
  if (diff === "入门") return "diff-easy";
  if (diff === "普及-") return "diff-mid1";
  if (diff === "普及/提高-") return "diff-mid2";
  return "diff-hard";
}

/* Bind Wasm Engine & Silent Testdata Status Pills */
if (window.WasmJudge) {
  window.WasmJudge.onEngineStatus((st) => {
    const pill = document.getElementById("enginePill");
    const txt = document.getElementById("engineStatusText");
    if (!pill || !txt) return;
    pill.className = st.ready ? "engine-pill ready" : "engine-pill waking";
    txt.textContent = st.text || "本地 Wasm 就绪";
  });

  window.WasmJudge.onTestdataStatus((pid, st) => {
    if (!state.currentProblem || state.currentProblem.id !== pid) return;
    const badge = document.getElementById("wbTestdataBadge");
    if (!badge) return;
    badge.className = st.ready ? "badge verdict-AC" : "badge verdict-TLE";
    badge.textContent = st.text;
  });
}

async function bootstrap() {
  try {
    const data = await apiFetch("/api/bootstrap");
    document.getElementById("siteNameText").textContent = data.site_name || "LiteOJ";
    document.title = `${data.site_name || "LiteOJ"} - 浏览器 Wasm 在线评测平台`;
    state.authPolicy = data.auth_policy || state.authPolicy;
    state.user = data.user || null;
    if (!state.user && state.token) {
      state.token = "";
      localStorage.removeItem("liteoj_token");
    }
    const notice = document.getElementById("noticeBar");
    if (data.announcement) {
      notice.textContent = data.announcement;
      notice.classList.remove("hidden");
    } else {
      notice.classList.add("hidden");
    }
  } catch (err) {
    console.warn("Bootstrap delayed:", err);
  }
  renderAuthArea();
  await loadProblems();
}

function renderAuthArea() {
  const el = document.getElementById("authArea");
  if (state.user) {
    const roleBadge =
      state.user.role === "teacher" || state.user.role === "admin"
        ? `<span class="badge diff-hard">教师</span>`
        : `<span class="badge diff-easy" title="已通过题目数">AC ${state.user.solved_count || 0}</span>`;
    el.innerHTML = `
      ${roleBadge}
      <span style="font-size:13px;font-weight:600;">${esc(state.user.nickname || state.user.username)}</span>
      <button class="btn btn-sm" onclick="logoutUser()">退出</button>
    `;
  } else {
    const opsHint = localStorage.getItem("liteoj_ops_token")
      ? `<span class="badge diff-hard" title="当前浏览器已持有教务后台凭证">教师会话</span>`
      : "";
    const guestBtn = state.authPolicy.allow_guest
      ? `<button class="btn btn-sm" onclick="startGuestSession()">免登体验</button>`
      : "";
    const loginLabel = state.authPolicy.allow_register ? "登录 / 注册" : "账号登录";
    el.innerHTML = `
      ${opsHint}
      ${guestBtn}
      <button class="btn btn-sm btn-primary" onclick="openAuthModal('login')">${loginLabel}</button>
    `;
  }
}

function navigate(view) {
  state.currentView = view;
  document.querySelectorAll(".nav-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.nav === view);
  });
  ["problems", "lists", "workbench", "submissions", "leaderboard"].forEach((v) => {
    const sec = document.getElementById(`view-${v}`);
    if (sec) sec.classList.toggle("hidden", v !== view);
  });
  if (view === "problems") loadProblems();
  if (view === "lists") {
    closeListDetail(false);
    loadProblemLists();
  }
  if (view === "submissions") loadSubmissions();
  if (view === "leaderboard") loadLeaderboard();
}

/* 1. Problems Lobby */
function resetProblemFilters() {
  document.getElementById("probSearch").value = "";
  document.getElementById("probDiff").value = "";
  loadProblems();
}

async function loadProblems() {
  const q = document.getElementById("probSearch").value.trim();
  const diff = document.getElementById("probDiff").value;
  const tbody = document.getElementById("problemsTbody");
  try {
    const data = await apiFetch(`/api/problems?q=${encodeURIComponent(q)}&difficulty=${encodeURIComponent(diff)}`);
    if (!data.problems.length) {
      tbody.innerHTML = `<tr><td colspan="7" style="text-align:center;color:var(--text-muted);padding:28px;">暂无匹配的题目</td></tr>`;
      return;
    }
    tbody.innerHTML = data.problems
      .map((p) => {
        const st =
          p.user_status === "AC"
            ? `<span class="badge verdict-AC">✓ AC</span>`
            : p.user_status === "TRIED"
            ? `<span class="badge verdict-TLE">${p.user_best_score}分</span>`
            : `<span style="color:var(--text-muted);font-size:12px;">—</span>`;
        const tagsHtml = (p.tags || "")
          .split(",")
          .filter(Boolean)
          .map((t) => `<span class="tag-chip">${esc(t.trim())}</span>`)
          .join("");
        return `
          <tr class="clickable-row" onclick="openProblem('${esc(p.id)}', false)">
            <td>${st}</td>
            <td style="font-family:var(--font-mono);font-weight:600;">${esc(p.id)}</td>
            <td style="font-weight:600;color:var(--primary);">${esc(p.title)}</td>
            <td>${tagsHtml}</td>
            <td><span class="badge ${diffBadgeClass(p.difficulty)}">${esc(p.difficulty)}</span></td>
            <td style="font-size:12.5px;color:var(--text-muted);">${p.time_limit_ms}ms / ${p.memory_limit_mb}MB</td>
            <td style="font-family:var(--font-mono);font-size:12.5px;">${p.accepted_count} / ${p.submit_count}</td>
          </tr>
        `;
      })
      .join("");
  } catch (err) {
    tbody.innerHTML = `<tr><td colspan="7" style="color:var(--wa);padding:20px;">加载失败：${esc(err.message)}</td></tr>`;
  }
}

/* 2. Problem Lists (题单) */
async function loadProblemLists() {
  const grid = document.getElementById("sheetsGrid");
  try {
    const data = await apiFetch("/api/lists");
    if (!data.lists.length) {
      grid.innerHTML = `<div class="card" style="grid-column:1/-1;text-align:center;color:var(--text-muted);">暂无公开题单，老师可在 /ops 后台新建专题或作业题单。</div>`;
      return;
    }
    grid.innerHTML = data.lists
      .map((pl) => {
        const chips = (pl.problem_ids || [])
          .slice(0, 6)
          .map((pid) => `<span class="tag-chip" style="font-family:var(--font-mono);">${esc(pid)}</span>`)
          .join("");
        const more =
          (pl.problem_ids || []).length > 6 ? `<span class="tag-chip">+${pl.problem_ids.length - 6}</span>` : "";
        const doneCls = pl.progress_pct === 100 && pl.problem_count > 0 ? "done" : "";
        return `
          <div class="sheet-card" onclick="openProblemListDetail('${esc(pl.id)}')">
            <div>
              <div class="sheet-header">
                <span class="badge diff-mid2">${esc(pl.category || "专题训练")}</span>
                <span style="font-family:var(--font-mono);font-size:12px;color:var(--text-muted);">${esc(pl.id)} · 共 ${pl.problem_count} 题</span>
              </div>
              <div class="sheet-title">${esc(pl.title)}</div>
              <p class="sheet-desc">${esc(pl.description || "按顺序完成本专题精选题目。")}</p>
              <div style="margin-top:10px;">${chips}${more}</div>
            </div>
            <div>
              <div style="display:flex;justify-content:space-between;font-size:12px;color:var(--text-muted);margin-bottom:5px;">
                <span>闯关进度</span>
                <span style="font-weight:600;color:var(--text);">${pl.user_solved_count} / ${pl.problem_count} (${pl.progress_pct}%)</span>
              </div>
              <div class="progress-track">
                <div class="progress-fill ${doneCls}" style="width:${pl.progress_pct}%"></div>
              </div>
            </div>
          </div>
        `;
      })
      .join("");
  } catch (err) {
    grid.innerHTML = `<div class="card" style="color:var(--wa);">加载题单失败：${esc(err.message)}</div>`;
  }
}

async function openProblemListDetail(listId) {
  const data = await apiFetch(`/api/lists/${encodeURIComponent(listId)}`);
  state.activeList = {
    id: data.list.id,
    title: data.list.title,
    problems: data.problems || [],
  };
  document.getElementById("listsGridWrap").classList.add("hidden");
  document.getElementById("listDetailWrap").classList.remove("hidden");
  document.getElementById("ldCategory").textContent = data.list.category || "专题训练";
  document.getElementById("ldIdBadge").textContent = `题单编号: ${data.list.id}`;
  document.getElementById("ldTitle").textContent = data.list.title;
  document.getElementById("ldDesc").textContent = data.list.description || "";
  document.getElementById("ldProgressText").textContent = `${data.list.user_solved_count} / ${data.list.problem_count} (${data.list.progress_pct}%)`;
  const bar = document.getElementById("ldProgressBar");
  bar.style.width = `${data.list.progress_pct}%`;
  bar.classList.toggle("done", data.list.progress_pct === 100 && data.list.problem_count > 0);

  const tbody = document.getElementById("ldProblemsTbody");
  tbody.innerHTML = (data.problems || [])
    .map((p, idx) => {
      const st =
        p.user_status === "AC"
          ? `<span class="badge verdict-AC">✓ AC</span>`
          : p.user_status === "TRIED"
          ? `<span class="badge verdict-TLE">${p.user_best_score}分</span>`
          : `<span style="color:var(--text-muted);font-size:12px;">待挑战</span>`;
      const tagsHtml = (p.tags || "")
        .split(",")
        .filter(Boolean)
        .map((t) => `<span class="tag-chip">${esc(t.trim())}</span>`)
        .join("");
      return `
        <tr class="clickable-row" onclick="openProblem('${esc(p.id)}', true)">
          <td style="font-family:var(--font-mono);color:var(--text-muted);">#${idx + 1}</td>
          <td>${st}</td>
          <td style="font-family:var(--font-mono);font-weight:600;">${esc(p.id)}</td>
          <td style="font-weight:600;color:var(--primary);">${esc(p.title)}</td>
          <td>${tagsHtml}</td>
          <td><span class="badge ${diffBadgeClass(p.difficulty)}">${esc(p.difficulty)}</span></td>
          <td style="font-family:var(--font-mono);font-size:12.5px;">${p.accepted_count} / ${p.submit_count}</td>
        </tr>
      `;
    })
    .join("");

  const probs = data.problems || [];
  const bHead = document.getElementById("ldBoardThead");
  const bBody = document.getElementById("ldBoardTbody");
  bHead.innerHTML = `
    <tr>
      <th style="width:68px">排名</th>
      <th>学员</th>
      <th style="width:96px">题单通过</th>
      <th style="width:96px">题单总分</th>
      ${probs.map((p, i) => `<th style="text-align:center;">#${i + 1} ${esc(p.id)}</th>`).join("")}
    </tr>
  `;
  if (!data.leaderboard || !data.leaderboard.length) {
    bBody.innerHTML = `<tr><td colspan="${4 + probs.length}" style="text-align:center;color:var(--text-muted);padding:24px;">暂无提交记录，快来拿下本题单首杀！</td></tr>`;
  } else {
    bBody.innerHTML = data.leaderboard
      .map((row, idx) => {
        const cells = probs
          .map((p) => {
            const cell = (row.per_problem || {})[p.id];
            if (!cell) return `<td style="text-align:center;color:var(--text-muted);">—</td>`;
            const cls = cell.status === "AC" ? "verdict-AC" : "verdict-TLE";
            return `<td style="text-align:center;"><span class="badge ${cls}">${cell.score}</span></td>`;
          })
          .join("");
        return `
          <tr>
            <td style="font-weight:700;">#${idx + 1}</td>
            <td><strong>${esc(row.nickname || row.username)}</strong> <span style="color:var(--text-muted);font-size:12px;">(@${esc(row.username)})</span></td>
            <td style="font-weight:700;color:var(--ac);">${row.ac_count} / ${probs.length}</td>
            <td style="font-family:var(--font-mono);font-weight:600;">${row.total_score}</td>
            ${cells}
          </tr>
        `;
      })
      .join("");
  }
  switchListSubTab("probs");
}

function closeListDetail(reload = true) {
  document.getElementById("listDetailWrap").classList.add("hidden");
  document.getElementById("listsGridWrap").classList.remove("hidden");
  if (reload) loadProblemLists();
}

function switchListSubTab(tab) {
  document.getElementById("ldTabProbsBtn").classList.toggle("active", tab === "probs");
  document.getElementById("ldTabBoardBtn").classList.toggle("active", tab === "board");
  document.getElementById("ldProbsPanel").classList.toggle("hidden", tab !== "probs");
  document.getElementById("ldBoardPanel").classList.toggle("hidden", tab !== "board");
}

/* 3. Split-Pane Workbench + Silent Testdata Preload + Hydro-Style Teacher Panel */
function updateProblemTeacherUi() {
  if (!state.currentProblem) return;
  const p = state.currentProblem;
  const teacher = isTeacherUser();
  const quickBtn = document.getElementById("wbTeacherQuickBtn");
  const tabBtn = document.getElementById("wbSubsTabBtn");
  const teacherControls = document.getElementById("wbTeacherControls");
  if (teacher) {
    quickBtn.classList.remove("hidden");
    quickBtn.textContent = `全班评测记录 (${p.submit_count || 0})`;
    tabBtn.textContent = `全班评测记录 (${p.submit_count || 0})`;
    teacherControls.classList.remove("hidden");
  } else {
    quickBtn.classList.add("hidden");
    tabBtn.textContent = "我的提交";
    teacherControls.classList.add("hidden");
  }
}

async function openProblem(problemId, fromSheet = false) {
  if (!fromSheet) {
    state.activeList = null;
  }
  const p = await apiFetch(`/api/problems/${encodeURIComponent(problemId)}`);
  state.currentProblem = p;

  document.querySelectorAll(".nav-btn").forEach((b) => b.classList.remove("active"));
  ["problems", "lists", "submissions", "leaderboard"].forEach((v) => {
    document.getElementById(`view-${v}`).classList.add("hidden");
  });
  document.getElementById("view-workbench").classList.remove("hidden");
  state.currentView = "workbench";

  const strip = document.getElementById("wbSheetStrip");
  if (state.activeList && state.activeList.problems.length) {
    const idx = state.activeList.problems.findIndex((x) => x.id === p.id);
    if (idx !== -1) {
      strip.classList.remove("hidden");
      document.getElementById("wbSheetInfo").textContent = `← 返回题单「${state.activeList.title}」 (${idx + 1} / ${state.activeList.problems.length})`;
      document.getElementById("wbPrevProbBtn").disabled = idx === 0;
      document.getElementById("wbNextProbBtn").disabled = idx === state.activeList.problems.length - 1;
    } else {
      strip.classList.add("hidden");
    }
  } else {
    strip.classList.add("hidden");
  }

  document.getElementById("wbTitle").textContent = `${p.id}  ${p.title}`;
  renderWorkbenchMetaRow(p);

  document.getElementById("wbStatementMd").innerHTML = renderMarkdown(p.statement_md);
  document.getElementById("wbSampleIn").textContent = p.sample_in || "";
  document.getElementById("wbSampleOut").textContent = p.sample_out || "";
  document.getElementById("customInputBox").value = p.sample_in || "";

  if (p.solution_locked) {
    document.getElementById("wbSolutionMd").innerHTML = `<div class="card" style="background:var(--surface-alt);text-align:center;color:var(--text-muted);">老师已开启「AC 后解锁题解」，独立通过本题所有测试点后即可查看标程与解析。</div>`;
  } else if (p.solution_md) {
    document.getElementById("wbSolutionMd").innerHTML = renderMarkdown(p.solution_md);
  } else {
    document.getElementById("wbSolutionMd").innerHTML = `<p style="color:var(--text-muted);">本题暂未上传题解。</p>`;
  }

  updateProblemTeacherUi();
  switchWbTab("statement");
  restoreCodeFromStorage();
  switchDrawerTab("custom");

  // Silently preload testcases into IndexedDB/memory & pre-warm local Wasm compiler right away!
  if (window.WasmJudge) {
    window.WasmJudge.preloadProblemData(p.id).catch((err) => {
      console.warn("Silent testdata preload error:", err);
    });
    window.WasmJudge.warmCompiler(document.getElementById("langSelect").value);
  }
}

function renderWorkbenchMetaRow(p) {
  const tagsHtml = (p.tags || "")
    .split(",")
    .filter(Boolean)
    .map((t) => `<span class="tag-chip">${esc(t.trim())}</span>`)
    .join("");
  const solvedBadge = p.user_status === "AC" ? `<span class="badge verdict-AC">已通过</span>` : "";
  document.getElementById("wbMetaRow").innerHTML = `
    <span class="badge ${diffBadgeClass(p.difficulty)}">${esc(p.difficulty)}</span>
    ${solvedBadge}
    <span id="wbTestdataBadge" class="badge verdict-TLE">正在静默下载测试点...</span>
    <span>时限: <strong>${p.time_limit_ms} ms</strong></span>
    <span>内存: <strong>${p.memory_limit_mb} MB</strong></span>
    <span id="wbPassRatioText">通过: ${p.accepted_count}/${p.submit_count}</span>
    <span>${tagsHtml}</span>
  `;
}

function backToActiveSheet() {
  if (!state.activeList) {
    navigate("lists");
    return;
  }
  const lid = state.activeList.id;
  navigate("lists");
  openProblemListDetail(lid);
}

function stepSheetProblem(delta) {
  if (!state.activeList || !state.currentProblem) return;
  const idx = state.activeList.problems.findIndex((x) => x.id === state.currentProblem.id);
  const next = state.activeList.problems[idx + delta];
  if (next) openProblem(next.id, true);
}

function switchWbTab(tab) {
  document.querySelectorAll("[data-wbtab]").forEach((b) => {
    b.classList.toggle("active", b.dataset.wbtab === tab);
  });
  document.getElementById("wbTabStatement").classList.toggle("hidden", tab !== "statement");
  document.getElementById("wbTabSolution").classList.toggle("hidden", tab !== "solution");
  document.getElementById("wbTabMysubs").classList.toggle("hidden", tab !== "mysubs");
  if (tab === "mysubs" && state.currentProblem) {
    loadProblemSubmissionsPanel();
  }
}

async function loadProblemSubmissionsPanel() {
  if (!state.currentProblem) return;
  const pid = state.currentProblem.id;
  const box = document.getElementById("wbMySubsList");
  const teacher = isTeacherUser();

  if (!teacher && !state.user) {
    box.innerHTML = `<p style="color:var(--text-muted);">登录后可查看本题历史提交。</p>`;
    return;
  }

  try {
    let url;
    if (teacher) {
      const uq = document.getElementById("wbSubUserFilter").value.trim();
      const sq = document.getElementById("wbSubStatusFilter").value;
      url = `/api/submissions?problem_id=${encodeURIComponent(pid)}&username=${encodeURIComponent(uq)}&status=${encodeURIComponent(sq)}&mine=0&limit=200`;
    } else {
      url = `/api/submissions?problem_id=${encodeURIComponent(pid)}&mine=1&limit=40`;
    }
    const data = await apiFetch(url);
    state.cachedProblemSubs = data.submissions || [];
    renderCachedProblemSubmissions();
  } catch (err) {
    box.innerHTML = `<p style="color:var(--wa);">加载评测记录失败：${esc(err.message)}</p>`;
  }
}

function renderCachedProblemSubmissions() {
  const box = document.getElementById("wbMySubsList");
  const teacher = isTeacherUser();
  let rows = state.cachedProblemSubs.slice();

  if (teacher) {
    const distinctUsers = new Set(rows.map((r) => r.username));
    const acUsers = new Set(rows.filter((r) => r.status === "AC").map((r) => r.username));
    document.getElementById("wbTeacherStats").innerHTML = `
      <span><strong>本题全班概况：</strong>筛选匹配 <strong>${rows.length}</strong> 次提交 · <strong>${distinctUsers.size}</strong> 名账号参与 · <strong style="color:var(--ac);">${acUsers.size}</strong> 人已 AC</span>
      <span style="font-size:12px;">点击任意记录可检查源码与各测试点输入/输出/期望对照</span>
    `;
    if (document.getElementById("wbSubLatestOnly").checked) {
      const seen = new Set();
      rows = rows.filter((r) => {
        if (seen.has(r.username)) return false;
        seen.add(r.username);
        return true;
      });
    }
  }

  if (!rows.length) {
    box.innerHTML = `<p style="color:var(--text-muted);text-align:center;padding:18px 0;">暂无符合条件的本题评测记录。</p>`;
    return;
  }

  if (teacher) {
    box.innerHTML = `
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>#ID</th>
              <th>学生</th>
              <th>状态 / 得分</th>
              <th>语言</th>
              <th>耗时 / 内存</th>
              <th>提交时间</th>
            </tr>
          </thead>
          <tbody>
            ${rows
              .map((s) => {
                const mb = Math.round((s.memory_kb || 0) / 102.4) / 10;
                const guestChip = s.is_guest ? `<span class="tag-chip">访客</span>` : "";
                const ts = String(s.created_at || "").slice(5, 19).replace("T", " ");
                return `
                  <tr class="clickable-row" onclick="openSubmissionDetail(${s.id})">
                    <td style="font-family:var(--font-mono);">#${s.id}</td>
                    <td>
                      <strong>${esc(s.nickname || s.username)}</strong> ${guestChip}
                      <div style="font-size:11.5px;color:var(--text-muted);font-family:var(--font-mono);">@${esc(s.username)}</div>
                    </td>
                    <td>
                      <span class="badge verdict-${esc(s.status)}">${esc(s.status)}</span>
                      <strong style="margin-left:4px;">${s.score}</strong>
                    </td>
                    <td style="font-family:var(--font-mono);font-size:12px;">${s.lang === "cpp17" ? "C++17" : "Py3"}</td>
                    <td style="font-family:var(--font-mono);font-size:12px;">${s.time_ms}ms / ${mb}M</td>
                    <td style="font-size:12px;color:var(--text-muted);">${esc(ts)}</td>
                  </tr>
                `;
              })
              .join("")}
          </tbody>
        </table>
      </div>
    `;
  } else {
    box.innerHTML = `
      <table>
        <thead><tr><th>#</th><th>状态</th><th>得分</th><th>语言</th><th>耗时 / 内存</th><th>时间</th></tr></thead>
        <tbody>
          ${rows
            .map((s) => {
              const mb = Math.round((s.memory_kb || 0) / 102.4) / 10;
              const ts = String(s.created_at || "").slice(5, 19).replace("T", " ");
              return `
                <tr class="clickable-row" onclick="openSubmissionDetail(${s.id})">
                  <td style="font-family:var(--font-mono);">#${s.id}</td>
                  <td><span class="badge verdict-${esc(s.status)}">${esc(s.status)}</span></td>
                  <td><strong>${s.score}</strong></td>
                  <td style="font-family:var(--font-mono);font-size:12px;">${s.lang === "cpp17" ? "C++17" : "Py3"}</td>
                  <td style="font-family:var(--font-mono);font-size:12px;">${s.time_ms}ms / ${mb}M</td>
                  <td style="font-size:12px;color:var(--text-muted);">${esc(ts)}</td>
                </tr>`;
            })
            .join("")}
        </tbody>
      </table>
    `;
  }
}

/* Editor Mechanics */
const editorEl = document.getElementById("codeEditor");
const gutterEl = document.getElementById("lineNumbers");

function updateLineNumbers() {
  const lines = editorEl.value.split("\n").length;
  let html = "";
  for (let i = 1; i <= lines; i++) html += i + "<br>";
  gutterEl.innerHTML = html;
}

editorEl.addEventListener("input", () => {
  updateLineNumbers();
  saveCodeToStorage();
});

editorEl.addEventListener("scroll", () => {
  gutterEl.scrollTop = editorEl.scrollTop;
});

editorEl.addEventListener("keydown", (e) => {
  if (e.key === "Tab") {
    e.preventDefault();
    const start = editorEl.selectionStart;
    const end = editorEl.selectionEnd;
    editorEl.value = editorEl.value.substring(0, start) + "    " + editorEl.value.substring(end);
    editorEl.selectionStart = editorEl.selectionEnd = start + 4;
    updateLineNumbers();
    saveCodeToStorage();
  } else if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
    e.preventDefault();
    submitFormalCode();
  }
});

function storageKey() {
  const pid = state.currentProblem ? state.currentProblem.id : "scratch";
  const lang = document.getElementById("langSelect").value;
  return `liteoj_code_${pid}_${lang}`;
}

function saveCodeToStorage() {
  localStorage.setItem(storageKey(), editorEl.value);
}

function restoreCodeFromStorage() {
  const lang = document.getElementById("langSelect").value;
  const saved = localStorage.getItem(storageKey());
  editorEl.value = saved !== null ? saved : CODE_TEMPLATES[lang];
  updateLineNumbers();
}

function onLangChange() {
  restoreCodeFromStorage();
  if (window.WasmJudge) {
    window.WasmJudge.warmCompiler(document.getElementById("langSelect").value);
  }
}

function resetCodeTemplate() {
  const lang = document.getElementById("langSelect").value;
  editorEl.value = CODE_TEMPLATES[lang];
  updateLineNumbers();
  saveCodeToStorage();
}

function switchDrawerTab(tab) {
  document.getElementById("drawerTabCustomBtn").classList.toggle("active", tab === "custom");
  document.getElementById("drawerTabJudgeBtn").classList.toggle("active", tab === "judge");
  document.getElementById("drawerCustomPanel").classList.toggle("hidden", tab !== "custom");
  document.getElementById("drawerJudgePanel").classList.toggle("hidden", tab !== "judge");
}

function fillSampleToCustom() {
  if (!state.currentProblem) return;
  document.getElementById("customInputBox").value = state.currentProblem.sample_in || "";
  switchDrawerTab("custom");
}

function copyTextById(id) {
  const txt = document.getElementById(id).textContent;
  navigator.clipboard?.writeText(txt);
}

/* 100% Browser-Local Wasm Self-Test & Local Multi-Testcase Formal Judge */
async function ensureLoggedInOrGuest() {
  if (state.user) return true;
  if (state.authPolicy.allow_guest) {
    await startGuestSession();
    return Boolean(state.user);
  }
  openAuthModal("login");
  return false;
}

async function runCustomTest() {
  switchDrawerTab("custom");
  const btn = document.getElementById("runCustomBtn");
  const outBox = document.getElementById("customOutputBox");
  const outMeta = document.getElementById("customOutMeta");
  const lang = document.getElementById("langSelect").value;
  const code = editorEl.value;
  const customInput = document.getElementById("customInputBox").value;

  if (!code.trim()) {
    outBox.textContent = "请先输入代码再执行本地自测。";
    return;
  }

  btn.disabled = true;
  outMeta.textContent = "本地 Wasm 自测运行中...";
  outBox.textContent =
    lang === "cpp17"
      ? "正在浏览器本地 Clang 22 Wasm 编译并执行（首次加载引擎约需数秒缓存）..."
      : "正在浏览器本地 Pyodide Wasm 执行自测...";

  try {
    const tLimit = state.currentProblem ? Math.max(2000, state.currentProblem.time_limit_ms) : 2500;
    const mLimit = state.currentProblem ? Math.max(128, state.currentProblem.memory_limit_mb) : 256;
    const res = await window.WasmJudge.runCustom(lang, code, customInput, tLimit, mLimit);
    const mb = Math.round((res.memory_kb || 0) / 102.4) / 10;
    outMeta.textContent = `本地自测: ${res.status} · 耗时: ${res.time_ms} ms · 内存: ${mb} MB（零服务器通信）`;
    if (res.status === "CE") {
      outBox.textContent = `[编译 / 语法错误]\n${res.stderr}`;
    } else {
      outBox.textContent = (res.output || "") + (res.stderr ? `\n[stderr]\n${res.stderr}` : "");
    }
  } catch (err) {
    outMeta.textContent = "本地自测异常";
    outBox.textContent = `本地 Wasm 运行失败：${err.message}`;
  } finally {
    btn.disabled = false;
  }
}

async function submitFormalCode() {
  if (!state.currentProblem) return;
  if (!(await ensureLoggedInOrGuest())) return;

  const prob = state.currentProblem;
  const lang = document.getElementById("langSelect").value;
  const code = editorEl.value;
  if (!code.trim()) return;

  switchDrawerTab("judge");
  const btn = document.getElementById("submitCodeBtn");
  const box = document.getElementById("judgeResultBox");
  btn.disabled = true;

  try {
    const localVerdict = await window.WasmJudge.judgeProblem(prob, lang, code, (prog) => {
      let partialMatrix = "";
      if (prog.details && prog.details.length) {
        partialMatrix =
          `<div class="tc-matrix">` +
          prog.details
            .map((d) => {
              const mb = Math.round((d.memory_kb || 0) / 102.4) / 10;
              return `
                <div class="tc-cell verdict-${esc(d.status)}">
                  <div class="tc-cell-top"><span>#${d.case}</span><span>${esc(d.status)}</span></div>
                  <div class="tc-cell-meta">${d.time_ms}ms / ${mb}M</div>
                </div>
              `;
            })
            .join("") +
          `</div>`;
      }
      box.innerHTML = `<span class="badge verdict-JUDGING">本地 Wasm 评测中</span> ${esc(prog.text || "")}${partialMatrix}`;
    });

    box.innerHTML = `<span class="badge verdict-${esc(localVerdict.status)}">${esc(localVerdict.status)} (${localVerdict.score}分)</span> 本地评测完成，正在向后端同步源码与各测试点明细...`;

    const saved = await apiFetch("/api/submit-wasm", {
      method: "POST",
      body: JSON.stringify({
        problem_id: prob.id,
        lang,
        code,
        status: localVerdict.status,
        score: localVerdict.score,
        time_ms: localVerdict.time_ms,
        memory_kb: localVerdict.memory_kb,
        compile_msg: localVerdict.compile_msg || "",
        details: localVerdict.details || [],
      }),
    });

    const summaryRecord = {
      id: saved.submission_id,
      status: localVerdict.status,
      score: localVerdict.score,
      time_ms: localVerdict.time_ms,
      memory_kb: localVerdict.memory_kb,
      compile_msg: localVerdict.compile_msg,
      details: localVerdict.details,
    };
    box.innerHTML = renderVerdictSummaryHtml(summaryRecord);

    if (saved.user) {
      state.user = saved.user;
      renderAuthArea();
    }
    if (saved.problem_stats && state.currentProblem && state.currentProblem.id === prob.id) {
      state.currentProblem.accepted_count = saved.problem_stats.accepted_count;
      state.currentProblem.submit_count = saved.problem_stats.submit_count;
      if (localVerdict.status === "AC") {
        state.currentProblem.user_status = "AC";
      }
      const ratioEl = document.getElementById("wbPassRatioText");
      if (ratioEl) {
        ratioEl.textContent = `通过: ${saved.problem_stats.accepted_count}/${saved.problem_stats.submit_count}`;
      }
      updateProblemTeacherUi();
    }
    if (localVerdict.status === "AC" && saved.unlocked_solution_md) {
      state.currentProblem.solution_locked = false;
      state.currentProblem.solution_md = saved.unlocked_solution_md;
      document.getElementById("wbSolutionMd").innerHTML = renderMarkdown(saved.unlocked_solution_md);
    }
    if (!document.getElementById("wbTabMysubs").classList.contains("hidden")) {
      loadProblemSubmissionsPanel();
    }
  } catch (err) {
    box.innerHTML = `<span style="color:var(--wa);">评测或归档失败：${esc(err.message)}</span>`;
  } finally {
    btn.disabled = false;
  }
}

function renderVerdictSummaryHtml(s) {
  const memMb = Math.round((s.memory_kb || 0) / 102.4) / 10;
  let html = `
    <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap;">
      <span class="badge verdict-${esc(s.status)}" style="font-size:14px;padding:4px 10px;">${esc(s.status)}</span>
      <span style="font-size:16px;font-weight:700;">OI 得分：${s.score} 分</span>
      <span style="font-size:12.5px;color:var(--text-muted);">最大单点耗时 ${s.time_ms} ms · 峰值内存 ${memMb} MB · 记录 #${s.id}</span>
    </div>
  `;
  if (s.status === "CE" && s.compile_msg) {
    html += `<pre style="background:#1e293b;color:#fca5a5;padding:10px;border-radius:8px;font-size:12px;margin-top:8px;overflow:auto;">${esc(s.compile_msg)}</pre>`;
  }
  if (s.details && s.details.length) {
    html +=
      `<div class="tc-matrix">` +
      s.details
        .map((d) => {
          const mb = Math.round((d.memory_kb || 0) / 102.4) / 10;
          return `
            <div class="tc-cell verdict-${esc(d.status)}">
              <div class="tc-cell-top"><span>#${d.case}</span><span>${esc(d.status)}</span></div>
              <div class="tc-cell-meta">${d.time_ms}ms / ${mb}M</div>
            </div>
          `;
        })
        .join("") +
      `</div>`;
  }
  return html;
}

/* 4. Submissions Feed & HydroOJ-Style Detail Modal (Code + Per-Testcase Input / Actual / Expected) */
async function loadSubmissions() {
  const pid = document.getElementById("subFilterProb").value.trim();
  const uname = document.getElementById("subFilterUser").value.trim();
  const st = document.getElementById("subFilterStatus").value;
  const mine = document.getElementById("subFilterMine").checked ? 1 : 0;
  const tbody = document.getElementById("submissionsTbody");
  try {
    const data = await apiFetch(
      `/api/submissions?problem_id=${encodeURIComponent(pid)}&username=${encodeURIComponent(uname)}&status=${encodeURIComponent(st)}&mine=${mine}`
    );
    if (!data.submissions.length) {
      tbody.innerHTML = `<tr><td colspan="9" style="text-align:center;color:var(--text-muted);padding:24px;">暂无提交记录</td></tr>`;
      return;
    }
    tbody.innerHTML = data.submissions
      .map((s) => {
        const mb = Math.round((s.memory_kb || 0) / 102.4) / 10;
        return `
          <tr class="clickable-row" onclick="openSubmissionDetail(${s.id})">
            <td style="font-family:var(--font-mono);">#${s.id}</td>
            <td><strong>${esc(s.nickname || s.username)}</strong> <span style="font-size:11.5px;color:var(--text-muted);">(@${esc(s.username)})</span></td>
            <td style="color:var(--primary);font-weight:600;">${esc(s.problem_id)} ${esc(s.problem_title || "")}</td>
            <td style="font-family:var(--font-mono);font-size:12px;">${s.lang === "cpp17" ? "C++17" : "Python 3"}</td>
            <td><span class="badge verdict-${esc(s.status)}">${esc(s.status)}</span></td>
            <td style="font-weight:700;">${s.score}</td>
            <td style="font-family:var(--font-mono);font-size:12.5px;">${s.time_ms} ms</td>
            <td style="font-family:var(--font-mono);font-size:12.5px;">${mb} MB</td>
            <td style="font-size:12px;color:var(--text-muted);">${esc(String(s.created_at || "").slice(0, 19).replace("T", " "))}</td>
          </tr>
        `;
      })
      .join("");
  } catch (err) {
    tbody.innerHTML = `<tr><td colspan="9" style="color:var(--wa);">${esc(err.message)}</td></tr>`;
  }
}

function copyDetailCode() {
  if (state.lastDetailCode) {
    navigator.clipboard?.writeText(state.lastDetailCode);
  }
}

function toggleAllAuditCases(expand) {
  document.querySelectorAll("#sdBody .tc-audit-body").forEach((el) => {
    el.classList.toggle("hidden", !expand);
  });
}

function toggleSingleAuditCase(idx) {
  const el = document.getElementById(`tcAuditBody_${idx}`);
  if (el) el.classList.toggle("hidden");
}

async function openSubmissionDetail(subId) {
  const s = await apiFetch(`/api/submissions/${subId}`);
  const ts = String(s.created_at || "").slice(0, 19).replace("T", " ");
  document.getElementById("sdTitle").textContent = `评测记录 #${s.id} — ${s.problem_id} ${s.problem_title || ""} · ${s.nickname || s.username} (@${s.username})`;
  state.lastDetailCode = s.code || "";

  let html = `
    <div style="font-size:12.5px;color:var(--text-muted);margin-bottom:8px;">
      提交者：<strong>${esc(s.nickname || s.username)}</strong> (@${esc(s.username)}) · 语言：<strong>${s.lang === "cpp17" ? "C++17 (Wasm)" : "Python 3 (Wasm)"}</strong> · 提交时间：${esc(ts)}
    </div>
  `;
  html += renderVerdictSummaryHtml(s);

  // Teacher Per-Testcase Input / Actual / Expected Inspector
  if (s.can_view_case_io && s.details && s.details.length) {
    const hasIoFields = s.details.some(
      (d) => d.input !== undefined || d.actual !== undefined || d.expected !== undefined
    );
    html += `
      <div style="margin-top:16px;">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;flex-wrap:wrap;gap:8px;">
          <div style="font-size:13.5px;font-weight:700;">各个测试点输入 / 实际输出 / 期望输出核查（教师专享）</div>
          ${
            hasIoFields
              ? `<div style="display:flex;gap:6px;">
                  <button type="button" class="btn btn-sm" onclick="toggleAllAuditCases(true)">全部展开</button>
                  <button type="button" class="btn btn-sm" onclick="toggleAllAuditCases(false)">全部折叠</button>
                </div>`
              : ""
          }
        </div>
    `;

    if (!hasIoFields) {
      html += `<div style="font-size:12.5px;color:var(--text-muted);background:var(--surface-alt);padding:10px 12px;border-radius:8px;">该记录为早期服务端模式生成，未保存单点输入输出快照；新提交的本地 Wasm 评测记录均自动附带完整单点输入、学生输出与期望输出。</div></div>`;
    } else {
      html +=
        `<div class="tc-audit-list">` +
        s.details
          .map((d, i) => {
            const isFail = d.status !== "AC";
            const mb = Math.round((d.memory_kb || 0) / 102.4) / 10;
            const bodyCls = isFail ? "tc-audit-body" : "tc-audit-body hidden";
            const inTxt = d.input !== undefined && d.input !== "" ? d.input : "(空输入)";
            const actTxt = d.actual !== undefined && d.actual !== "" ? d.actual : "(无标准输出)";
            const expTxt = d.expected !== undefined && d.expected !== "" ? d.expected : "(空输出)";
            const errBlock = d.stderr
              ? `<div style="margin-top:8px;padding:6px 9px;background:#fff1f2;border:1px solid #fecdd3;border-radius:6px;font-family:var(--font-mono);font-size:11.5px;color:#be123c;white-space:pre-wrap;">[运行时 stderr] ${esc(d.stderr)}</div>`
              : "";
            return `
              <div class="tc-audit-card ${isFail ? "is-fail" : ""}">
                <div class="tc-audit-head" onclick="toggleSingleAuditCase(${i})">
                  <div style="display:flex;align-items:center;gap:8px;">
                    <strong>测试点 #${d.case}</strong>
                    <span class="badge verdict-${esc(d.status)}">${esc(d.status)}</span>
                    <span style="font-size:12px;color:var(--text-muted);font-family:var(--font-mono);">${d.time_ms} ms / ${mb} MB</span>
                  </div>
                  <span style="font-size:12px;color:var(--primary);">点击展开 / 收起对照</span>
                </div>
                <div id="tcAuditBody_${i}" class="${bodyCls}">
                  <div class="tc-io-grid">
                    <div class="tc-io-col">
                      <div class="tc-io-title"><span>测试点输入 (输入什么)</span><span>${(d.input || "").length} chars</span></div>
                      <pre class="tc-io-pre">${esc(inTxt)}</pre>
                    </div>
                    <div class="tc-io-col ${isFail ? "is-mismatch" : ""}">
                      <div class="tc-io-title"><span>学生实际输出 (输出什么)</span><span>${(d.actual || "").length} chars</span></div>
                      <pre class="tc-io-pre">${esc(actTxt)}</pre>
                    </div>
                    <div class="tc-io-col">
                      <div class="tc-io-title"><span>标准期望输出 (期待什么)</span><span>${(d.expected || "").length} chars</span></div>
                      <pre class="tc-io-pre">${esc(expTxt)}</pre>
                    </div>
                  </div>
                  ${errBlock}
                </div>
              </div>
            `;
          })
          .join("") +
        `</div></div>`;
    }
  }

  if (s.can_view_code && s.code) {
    html += `
      <div style="margin-top:16px;">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
          <span style="font-size:13px;font-weight:700;">学生提交源代码 (${s.lang === "cpp17" ? "C++17" : "Python 3"})</span>
          <button type="button" class="btn btn-sm" onclick="copyDetailCode()">复制源代码</button>
        </div>
        <pre style="background:#14171f;color:#e5e9f0;padding:12px;border-radius:8px;font-family:var(--font-mono);font-size:12.5px;overflow:auto;max-height:360px;">${esc(s.code)}</pre>
      </div>
    `;
  } else {
    html += `<p style="margin-top:12px;font-size:12.5px;color:var(--text-muted);">注：为保证独立练习，仅提交者本人或教师账号可查看源代码及单点评测数据。</p>`;
  }

  document.getElementById("sdBody").innerHTML = html;
  document.getElementById("subDetailModal").classList.add("open");
}

function closeSubDetailModal() {
  document.getElementById("subDetailModal").classList.remove("open");
}

/* 5. Global Leaderboard */
async function loadLeaderboard() {
  const tbody = document.getElementById("leaderboardTbody");
  const data = await apiFetch("/api/leaderboard");
  if (!data.leaderboard.length) {
    tbody.innerHTML = `<tr><td colspan="6" style="text-align:center;color:var(--text-muted);padding:24px;">暂无上榜记录</td></tr>`;
    return;
  }
  tbody.innerHTML = data.leaderboard
    .map((u, idx) => {
      const rate = u.submit_count > 0 ? Math.round((u.solved_count * 100) / u.submit_count) : 0;
      const roleTag =
        u.role === "teacher" || u.role === "admin"
          ? `<span class="badge diff-hard">教师</span>`
          : u.is_guest
          ? `<span class="tag-chip">访客</span>`
          : "";
      return `
        <tr>
          <td style="font-weight:700;">#${idx + 1}</td>
          <td><strong>${esc(u.nickname || u.username)}</strong> ${roleTag}</td>
          <td style="font-family:var(--font-mono);color:var(--text-muted);">${esc(u.username)}</td>
          <td style="font-weight:700;color:var(--ac);">${u.solved_count}</td>
          <td style="font-family:var(--font-mono);">${u.submit_count}</td>
          <td style="font-family:var(--font-mono);">${rate}%</td>
        </tr>
      `;
    })
    .join("");
}

/* Auth Modal & Guest Session */
function openAuthModal(mode = "login") {
  state.authMode = mode;
  document.getElementById("authErrMsg").textContent = "";
  const isReg = mode === "register";
  document.getElementById("authModalTitle").textContent = isReg ? "注册新学员账号" : "学生 / 教师账号登录";
  document.getElementById("authNickRow").classList.toggle("hidden", !isReg);
  document.getElementById("authSubmitBtn").textContent = isReg ? "注册并登录" : "登录";
  document.getElementById("authSwitchBtn").textContent = isReg ? "已有账号？返回登录" : "没有账号？立即注册";
  document.getElementById("authSwitchBtn").classList.toggle("hidden", !isReg && !state.authPolicy.allow_register);
  document.getElementById("authModal").classList.add("open");
}

function closeAuthModal() {
  document.getElementById("authModal").classList.remove("open");
}

function toggleAuthMode() {
  openAuthModal(state.authMode === "login" ? "register" : "login");
}

async function submitAuthForm() {
  const username = document.getElementById("authUsername").value.trim();
  const nickname = document.getElementById("authNickname").value.trim();
  const password = document.getElementById("authPassword").value;
  const errEl = document.getElementById("authErrMsg");
  errEl.textContent = "";
  try {
    const path = state.authMode === "register" ? "/api/auth/register" : "/api/auth/login";
    const body = state.authMode === "register" ? { username, nickname, password } : { username, password };
    const res = await apiFetch(path, { method: "POST", body: JSON.stringify(body) });
    state.token = res.token;
    state.user = res.user;
    localStorage.setItem("liteoj_token", res.token);
    closeAuthModal();
    renderAuthArea();
    if (state.currentView === "problems") loadProblems();
    if (state.currentView === "lists") loadProblemLists();
    if (state.currentView === "workbench" && state.currentProblem) {
      openProblem(state.currentProblem.id, Boolean(state.activeList));
    }
  } catch (err) {
    errEl.textContent = err.message;
  }
}

async function startGuestSession() {
  try {
    const res = await apiFetch("/api/auth/guest", { method: "POST" });
    state.token = res.token;
    state.user = res.user;
    localStorage.setItem("liteoj_token", res.token);
    renderAuthArea();
  } catch (err) {
    alert(err.message);
  }
}

function logoutUser() {
  state.token = "";
  state.user = null;
  localStorage.removeItem("liteoj_token");
  renderAuthArea();
  if (state.currentView === "problems") loadProblems();
  if (state.currentView === "lists") loadProblemLists();
  if (state.currentView === "workbench") updateProblemTeacherUi();
}

bootstrap();
