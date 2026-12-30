let opsToken = localStorage.getItem("liteoj_ops_token") || "";
let allOpsProblems = [];
let lastBatchUsers = [];

function esc(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

async function opsFetch(path, opts = {}) {
  const headers = Object.assign({}, opts.headers || {});
  if (!(opts.body instanceof FormData) && !headers["Content-Type"]) {
    headers["Content-Type"] = "application/json";
  }
  if (opsToken) {
    headers["X-Ops-Token"] = opsToken;
  }
  const resp = await fetch(path, Object.assign({}, opts, { headers }));
  const data = await resp.json().catch(() => ({}));
  if (!resp.ok) {
    if (resp.status === 401 || resp.status === 403) {
      opsLogout(false);
    }
    throw new Error(data.detail || `操作失败 (${resp.status})`);
  }
  return data;
}

async function opsDoLogin() {
  const raw = document.getElementById("opsTokenInput").value.trim();
  const errEl = document.getElementById("opsLoginErr");
  errEl.textContent = "";
  try {
    const resp = await fetch("/ops/api/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ops_token: raw }),
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) throw new Error(data.detail || "OPS_TOKEN 验证失败");
    opsToken = data.ops_session_token;
    localStorage.setItem("liteoj_ops_token", opsToken);
    enterOpsConsole();
  } catch (err) {
    errEl.textContent = err.message;
  }
}

function opsLogout(clearInput = true) {
  opsToken = "";
  localStorage.removeItem("liteoj_ops_token");
  document.getElementById("opsMainWrap").classList.add("hidden");
  document.getElementById("opsLogoutBtn").classList.add("hidden");
  document.getElementById("opsLoginWrap").classList.remove("hidden");
  if (clearInput) document.getElementById("opsTokenInput").value = "";
}

async function enterOpsConsole() {
  try {
    await loadOpsOverview();
    document.getElementById("opsLoginWrap").classList.add("hidden");
    document.getElementById("opsMainWrap").classList.remove("hidden");
    document.getElementById("opsLogoutBtn").classList.remove("hidden");
    await loadOpsProblems();
    await loadOpsLists();
    resetProblemForm();
  } catch (_) {
    opsLogout(false);
  }
}

function switchOpsTab(tab) {
  document.querySelectorAll("[data-opstab]").forEach((b) => {
    b.classList.toggle("active", b.dataset.opstab === tab);
  });
  ["lists", "problems", "users", "settings"].forEach((t) => {
    document.getElementById(`opsTab-${t}`).classList.toggle("hidden", t !== tab);
  });
  if (tab === "lists") {
    loadOpsProblems().then(loadOpsLists);
  }
  if (tab === "problems") loadOpsProblems();
  if (tab === "users") loadOpsUsers();
  if (tab === "settings") loadOpsOverview();
}

/* Storage & Overview */
async function loadOpsOverview() {
  const data = await opsFetch("/ops/api/overview");
  const st = data.storage;
  document.getElementById("stEngineBadge").textContent = st.engine;
  document.getElementById("stStatsText").textContent = `题库 ${st.problems_count} 题 (${st.total_testcases} 测试点) · 账号 ${st.users_count} 个 · 累计提交 ${st.submissions_count} 次`;
  document.getElementById("stUsageBar").style.width = `${Math.max(1, Math.min(100, st.usage_percent))}%`;
  document.getElementById("stDetailText").textContent = `已用容量 ${st.db_mib} MiB / ${st.neon_free_limit_mib} MiB (${st.usage_percent}%) · 测试点 zlib 压缩后 ${st.testcases_compressed_mib} MiB (原始 ${st.testcases_raw_mib} MiB)`;

  const cfg = data.settings || {};
  document.getElementById("cfgSiteName").value = cfg.site_name || "";
  document.getElementById("cfgAnnouncement").value = cfg.announcement || "";
  document.getElementById("cfgAllowReg").value = cfg.allow_register || "1";
  document.getElementById("cfgAllowGuest").value = cfg.allow_guest || "1";
  document.getElementById("cfgSolAcOnly").value = cfg.solution_after_ac_only || "0";
}

async function saveOpsSettings() {
  await opsFetch("/ops/api/settings", {
    method: "POST",
    body: JSON.stringify({
      site_name: document.getElementById("cfgSiteName").value.trim(),
      announcement: document.getElementById("cfgAnnouncement").value.trim(),
      allow_register: document.getElementById("cfgAllowReg").value,
      allow_guest: document.getElementById("cfgAllowGuest").value,
      solution_after_ac_only: document.getElementById("cfgSolAcOnly").value,
    }),
  });
  alert("系统设置已更新生效！");
  loadOpsOverview();
}

async function opsPurgeGuests() {
  if (!confirm("确定清理全部临时游客账号及其测试提交记录？")) return;
  const res = await opsFetch("/ops/api/purge-guests", { method: "POST" });
  alert(`已清理 ${res.deleted_guests} 个游客账号`);
  loadOpsOverview();
  loadOpsUsers();
}

async function opsCompactSubmissions() {
  if (!confirm("该操作会清空历史非 AC 记录中的单点输入/输出快照以回收数据库空间（源码仍保留）。确定执行？")) return;
  const res = await opsFetch("/ops/api/compact-submissions", { method: "POST" });
  alert(`已压缩 ${res.compacted_rows} 条非 AC 历史提交冗余详情`);
  loadOpsOverview();
}

/* Tab 1: Problem Lists (题单管理) */
async function loadOpsLists() {
  const data = await opsFetch("/ops/api/lists");
  const tbody = document.getElementById("opsListsTbody");
  if (!data.lists.length) {
    tbody.innerHTML = `<tr><td colspan="6" style="text-align:center;color:var(--text-muted);">暂无题单</td></tr>`;
  } else {
    tbody.innerHTML = data.lists
      .map((pl) => {
        const pub = pl.is_public ? `<span class="badge verdict-AC">公开</span>` : `<span class="badge verdict-CE">隐藏</span>`;
        return `
          <tr>
            <td style="font-family:var(--font-mono);font-weight:600;">${esc(pl.id)}</td>
            <td><strong>${esc(pl.title)}</strong></td>
            <td><span class="tag-chip">${esc(pl.category)}</span></td>
            <td>${(pl.problem_ids || []).length} 题</td>
            <td>${pub}</td>
            <td>
              <button class="btn btn-sm" onclick='editOpsList(${JSON.stringify(pl).replace(/'/g, "&#39;")})'>编辑</button>
              <button class="btn btn-sm btn-danger" onclick="deleteOpsList('${esc(pl.id)}')">删除</button>
            </td>
          </tr>
        `;
      })
      .join("");
  }
  renderProblemPicker();
}

function parseCurrentPickerIds() {
  return document
    .getElementById("lfProblemIds")
    .value.split(/[\s,，]+/)
    .map((x) => x.trim())
    .filter(Boolean);
}

function renderProblemPicker() {
  const box = document.getElementById("lfProblemPicker");
  const selected = new Set(parseCurrentPickerIds());
  box.innerHTML = allOpsProblems
    .slice(0, 200)
    .map((p) => {
      const active = selected.has(p.id);
      const style = active ? "background:var(--primary);color:#fff;border-color:var(--primary);" : "";
      return `<button type="button" class="btn btn-sm" style="${style}" onclick="toggleProblemInList('${esc(p.id)}')">${esc(p.id)} ${esc(p.title.slice(0, 10))}</button>`;
    })
    .join("");
}

document.getElementById("lfProblemIds").addEventListener("input", renderProblemPicker);

function toggleProblemInList(pid) {
  const cur = parseCurrentPickerIds();
  const idx = cur.indexOf(pid);
  if (idx >= 0) cur.splice(idx, 1);
  else cur.push(pid);
  document.getElementById("lfProblemIds").value = cur.join(", ");
  renderProblemPicker();
}

function resetListForm() {
  document.getElementById("lfId").value = "";
  document.getElementById("lfCategory").value = "专题训练";
  document.getElementById("lfTitle").value = "";
  document.getElementById("lfDesc").value = "";
  document.getElementById("lfOrder").value = "10";
  document.getElementById("lfPublic").value = "1";
  document.getElementById("lfProblemIds").value = "";
  renderProblemPicker();
}

function editOpsList(pl) {
  document.getElementById("lfId").value = pl.id;
  document.getElementById("lfCategory").value = pl.category || "专题训练";
  document.getElementById("lfTitle").value = pl.title || "";
  document.getElementById("lfDesc").value = pl.description || "";
  document.getElementById("lfOrder").value = pl.sort_order ?? 10;
  document.getElementById("lfPublic").value = String(pl.is_public ?? 1);
  document.getElementById("lfProblemIds").value = (pl.problem_ids || []).join(", ");
  renderProblemPicker();
}

async function saveOpsList() {
  const id = document.getElementById("lfId").value.trim();
  const title = document.getElementById("lfTitle").value.trim();
  if (!id || !title) {
    alert("请填写题单编号与标题");
    return;
  }
  const res = await opsFetch("/ops/api/lists", {
    method: "POST",
    body: JSON.stringify({
      id,
      title,
      category: document.getElementById("lfCategory").value.trim() || "专题训练",
      description: document.getElementById("lfDesc").value.trim(),
      sort_order: Number(document.getElementById("lfOrder").value || 0),
      is_public: Number(document.getElementById("lfPublic").value),
      problem_ids: parseCurrentPickerIds(),
    }),
  });
  alert(`题单 ${res.id} 已保存（共关联 ${res.problem_count} 道有效题目）`);
  loadOpsLists();
}

async function deleteOpsList(lid) {
  if (!confirm(`确定删除题单 ${lid}？（不会删除题库中的原题）`)) return;
  await opsFetch(`/ops/api/lists/${encodeURIComponent(lid)}`, { method: "DELETE" });
  loadOpsLists();
}

/* Tab 2: Problems & HydroOJ .zip Importer */
async function loadOpsProblems() {
  const data = await opsFetch("/ops/api/problems");
  allOpsProblems = data.problems || [];
  const tbody = document.getElementById("opsProblemsTbody");
  tbody.innerHTML = allOpsProblems
    .map((p) => {
      const kb = Math.max(0.1, Math.round((p.compressed_bytes / 1024) * 10) / 10);
      return `
        <tr>
          <td style="font-family:var(--font-mono);font-weight:600;">${esc(p.id)}</td>
          <td>${esc(p.title)}</td>
          <td>${p.tc_count} 组</td>
          <td style="font-family:var(--font-mono);font-size:12px;">${kb} KB</td>
          <td>
            <button class="btn btn-sm" onclick="editOpsProblem('${esc(p.id)}')">编辑</button>
            <button class="btn btn-sm btn-danger" onclick="deleteOpsProblem('${esc(p.id)}')">删除</button>
          </td>
        </tr>
      `;
    })
    .join("");
}

function addTestcaseEditorRow(inVal = "", outVal = "") {
  const box = document.getElementById("pfTestcasesBox");
  const div = document.createElement("div");
  div.className = "tc-edit-row";
  div.style.cssText = "display:grid;grid-template-columns:1fr 1fr 60px;gap:8px;margin-bottom:8px;align-items:start;";
  div.innerHTML = `
    <textarea class="tc-in" rows="2" style="font-family:var(--font-mono);" placeholder="标准输入 (.in)">${esc(inVal)}</textarea>
    <textarea class="tc-out" rows="2" style="font-family:var(--font-mono);" placeholder="期望输出 (.out)">${esc(outVal)}</textarea>
    <button type="button" class="btn btn-sm btn-danger" onclick="this.parentElement.remove()">移除</button>
  `;
  box.appendChild(div);
}

function resetProblemForm() {
  document.getElementById("pfId").value = "";
  document.getElementById("pfTitle").value = "";
  document.getElementById("pfDiff").value = "普及-";
  document.getElementById("pfTags").value = "";
  document.getElementById("pfTime").value = "1000";
  document.getElementById("pfMem").value = "128";
  document.getElementById("pfPublic").value = "1";
  document.getElementById("pfStatement").value = "";
  document.getElementById("pfSampleIn").value = "";
  document.getElementById("pfSampleOut").value = "";
  document.getElementById("pfSolution").value = "";
  document.getElementById("pfTestcasesBox").innerHTML = "";
  addTestcaseEditorRow("", "");
}

async function editOpsProblem(pid) {
  const p = await opsFetch(`/ops/api/problems/${encodeURIComponent(pid)}`);
  document.getElementById("pfId").value = p.id;
  document.getElementById("pfTitle").value = p.title;
  document.getElementById("pfDiff").value = p.difficulty || "普及-";
  document.getElementById("pfTags").value = p.tags || "";
  document.getElementById("pfTime").value = p.time_limit_ms || 1000;
  document.getElementById("pfMem").value = p.memory_limit_mb || 128;
  document.getElementById("pfPublic").value = String(p.is_public ?? 1);
  document.getElementById("pfStatement").value = p.statement_md || "";
  document.getElementById("pfSampleIn").value = p.sample_in || "";
  document.getElementById("pfSampleOut").value = p.sample_out || "";
  document.getElementById("pfSolution").value = p.solution_md || "";
  const box = document.getElementById("pfTestcasesBox");
  box.innerHTML = "";
  (p.testcases || []).forEach((tc) => addTestcaseEditorRow(tc.in, tc.out));
  if (!(p.testcases || []).length) addTestcaseEditorRow("", "");
}

async function saveOpsProblem() {
  const tcs = [];
  document.querySelectorAll("#pfTestcasesBox .tc-edit-row").forEach((row) => {
    const tin = row.querySelector(".tc-in").value;
    const tout = row.querySelector(".tc-out").value;
    if (tin.trim() || tout.trim()) {
      tcs.push({ in: tin, out: tout });
    }
  });
  try {
    const res = await opsFetch("/ops/api/problems", {
      method: "POST",
      body: JSON.stringify({
        id: document.getElementById("pfId").value.trim(),
        title: document.getElementById("pfTitle").value.trim(),
        difficulty: document.getElementById("pfDiff").value,
        tags: document.getElementById("pfTags").value.trim(),
        time_limit_ms: Number(document.getElementById("pfTime").value || 1000),
        memory_limit_mb: Number(document.getElementById("pfMem").value || 128),
        is_public: Number(document.getElementById("pfPublic").value),
        statement_md: document.getElementById("pfStatement").value,
        sample_in: document.getElementById("pfSampleIn").value,
        sample_out: document.getElementById("pfSampleOut").value,
        solution_md: document.getElementById("pfSolution").value,
        testcases: tcs,
      }),
    });
    alert(`题目 ${res.problem.id} 已保存（${res.problem.tc_count} 组测试点，压缩后 ${res.problem.compressed_bytes} 字节）`);
    loadOpsProblems();
    loadOpsOverview();
  } catch (err) {
    alert(err.message);
  }
}

async function deleteOpsProblem(pid) {
  if (!confirm(`确定永久删除题目 ${pid} 及其全部测试数据与提交记录？`)) return;
  await opsFetch(`/ops/api/problems/${encodeURIComponent(pid)}`, { method: "DELETE" });
  loadOpsProblems();
  loadOpsOverview();
}

async function uploadHydroZip() {
  const fileEl = document.getElementById("zipFileInput");
  const msgEl = document.getElementById("zipImportMsg");
  if (!fileEl.files.length) {
    alert("请先选择 .zip 题目压缩包");
    return;
  }
  const fd = new FormData();
  fd.append("file", fileEl.files[0]);
  fd.append("list_id", document.getElementById("zipTargetListId").value.trim());
  fd.append("list_title", document.getElementById("zipTargetListTitle").value.trim());
  msgEl.style.color = "var(--primary)";
  msgEl.textContent = "正在解析并 zlib 压缩入库...";
  try {
    const res = await opsFetch("/ops/api/import-zip", { method: "POST", body: fd });
    const listNote = res.bound_list_id ? `，并自动关联至题单 ${res.bound_list_id}` : "";
    msgEl.style.color = "var(--ac)";
    msgEl.textContent = `✓ 成功导入 ${res.imported_count} 道题目${listNote}`;
    loadOpsProblems();
    loadOpsLists();
    loadOpsOverview();
  } catch (err) {
    msgEl.style.color = "var(--wa)";
    msgEl.textContent = `导入失败：${err.message}`;
  }
}

/* Tab 3: Teachers, Students & Batch Generator */
async function loadOpsUsers() {
  const q = document.getElementById("userSearchInput").value.trim();
  const kind = document.getElementById("userKindFilter").value;
  const data = await opsFetch(`/ops/api/users?q=${encodeURIComponent(q)}&kind=${encodeURIComponent(kind)}`);
  const tbody = document.getElementById("opsUsersTbody");
  tbody.innerHTML = (data.users || [])
    .map((u) => {
      const isTeacher = u.role === "teacher" || u.role === "admin";
      const roleTag = isTeacher
        ? `<span class="badge diff-hard">教师</span>`
        : u.is_guest
        ? `<span class="tag-chip">访客</span>`
        : `<span class="badge diff-easy">学员</span>`;
      const stTag = u.disabled ? `<span class="badge verdict-WA">已停用</span>` : `<span class="badge verdict-AC">正常</span>`;
      const toggleLabel = u.disabled ? "启用" : "停用";
      const roleSwitchBtn = `<button class="btn btn-sm" onclick="opsSwitchUserRole(${u.id}, '${isTeacher ? "student" : "teacher"}')">${
        isTeacher ? "设为学员" : "设为教师"
      }</button>`;
      return `
        <tr>
          <td>${u.id}</td>
          <td><strong>${esc(u.username)}</strong><br><span style="font-size:12px;color:var(--text-muted);">${esc(u.nickname)}</span></td>
          <td>${roleTag}</td>
          <td style="font-family:var(--font-mono);">${u.solved_count} / ${u.submit_count}</td>
          <td>${stTag}</td>
          <td style="display:flex;flex-wrap:wrap;gap:5px;">
            ${roleSwitchBtn}
            <button class="btn btn-sm" onclick="opsResetUserPwd(${u.id}, '${esc(u.username)}')">重置密码</button>
            <button class="btn btn-sm" onclick="opsToggleUser(${u.id}, ${u.disabled ? 0 : 1})">${toggleLabel}</button>
            <button class="btn btn-sm btn-danger" onclick="opsDeleteUser(${u.id}, '${esc(u.username)}')">删除</button>
          </td>
        </tr>
      `;
    })
    .join("");
}

async function opsCreateSingleUser() {
  const role = document.getElementById("suRole").value;
  const username = document.getElementById("suUsername").value.trim();
  const nickname = document.getElementById("suNickname").value.trim();
  const password = document.getElementById("suPassword").value;
  if (!username || !password) return alert("请填写用户名与密码");
  try {
    await opsFetch("/ops/api/users/create", {
      method: "POST",
      body: JSON.stringify({ username, nickname, password, role }),
    });
    document.getElementById("suUsername").value = "";
    document.getElementById("suNickname").value = "";
    document.getElementById("suPassword").value = "";
    loadOpsUsers();
    loadOpsOverview();
    alert(`已创建${role === "teacher" ? "任课教师" : "学员"}账号：${username}`);
  } catch (err) {
    alert(err.message);
  }
}

async function opsSwitchUserRole(uid, nextRole) {
  await opsFetch(`/ops/api/users/${uid}/update`, {
    method: "POST",
    body: JSON.stringify({ role: nextRole }),
  });
  loadOpsUsers();
}

async function opsBatchGenerateUsers() {
  try {
    const res = await opsFetch("/ops/api/users/batch", {
      method: "POST",
      body: JSON.stringify({
        prefix: document.getElementById("buPrefix").value.trim(),
        count: Number(document.getElementById("buCount").value || 10),
        start_num: Number(document.getElementById("buStart").value || 1),
        nickname_prefix: document.getElementById("buNickPrefix").value.trim() || "学员",
        uniform_password: document.getElementById("buUniformPwd").value.trim(),
      }),
    });
    lastBatchUsers = res.created || [];
    const lines = lastBatchUsers.map((u) => `${u.username}\t${u.nickname}\t${u.password}`);
    document.getElementById("buResultText").value = "账号\t昵称\t初始密码\n" + lines.join("\n");
    document.getElementById("buResultBox").classList.remove("hidden");
    loadOpsUsers();
    loadOpsOverview();
  } catch (err) {
    alert(err.message);
  }
}

function copyBatchCredentials() {
  const txt = document.getElementById("buResultText").value;
  navigator.clipboard?.writeText(txt);
  alert("已复制账号密码清单到剪贴板");
}

function downloadBatchCsv() {
  if (!lastBatchUsers.length) return;
  const rows = ["username,nickname,password"].concat(
    lastBatchUsers.map((u) => `"${u.username}","${u.nickname}","${u.password}"`)
  );
  const blob = new Blob(["\uFEFF" + rows.join("\n")], { type: "text/csv;charset=utf-8;" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `liteoj_accounts_${Date.now()}.csv`;
  a.click();
}

async function opsResetUserPwd(uid, uname) {
  const np = prompt(`请输入账号 ${uname} 的新密码（重置后旧会话立即下线）：`);
  if (!np) return;
  await opsFetch(`/ops/api/users/${uid}/update`, {
    method: "POST",
    body: JSON.stringify({ new_password: np }),
  });
  alert("密码已重置");
}

async function opsToggleUser(uid, disabledVal) {
  await opsFetch(`/ops/api/users/${uid}/update`, {
    method: "POST",
    body: JSON.stringify({ disabled: disabledVal }),
  });
  loadOpsUsers();
}

async function opsDeleteUser(uid, uname) {
  if (!confirm(`确定永久删除账号 ${uname} 及其全部答题数据？`)) return;
  await opsFetch(`/ops/api/users/${uid}`, { method: "DELETE" });
  loadOpsUsers();
  loadOpsOverview();
}

if (opsToken) {
  enterOpsConsole();
}
