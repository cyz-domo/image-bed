const state = { page: 1, hasNext: false, tab: "home", heroUrl: null, loggedIn: false, login: null, galleryRequest: 0, heroRequest: 0, uploading: false, lightboxOpener: null, lightboxIndex: 0, lightboxPage: 1, galleryPartition: "all", galleryScope: "mine", partitions: [], partitionConfig: {}, isAdmin: false, allowedUsers: [], allowlistLocked: false };
try { const savedScope = localStorage.getItem("image-bed.gallery-scope"); if (savedScope === "all" || savedScope === "mine") state.galleryScope = savedScope; } catch {}
const galleryPrefetches = new Map();
const GALLERY_CACHE_PREFIX = "image-bed.gallery.v2.";
const GALLERY_CACHE_TTL = 5 * 60 * 1000;
const GALLERY_CACHE_LIMIT = 24;
// 命中缓存后 60 秒内不再打网络：翻页时那一次 /api/history 请求是主要延迟来源
const GALLERY_FRESH_MS = 60 * 1000;
const WARM_THUMB_LIMIT = 24;
let activeHeroObjectUrl = null;
const $ = (id) => document.getElementById(id);
const escapeHtml = (text) => String(text ?? "").replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
function safeRemoteUrl(value) {
  try { const url = new URL(String(value || ""), location.origin); return url.protocol === "https:" ? url.href : ""; } catch { return ""; }
}

// 图片域名的 DNS+TLS 握手约 0.5 秒，提前在设置落地时就热好；index.html 里还有一条静态 preconnect 兜住首屏
function preconnectOrigin(value) {
  try {
    const origin = new URL(String(value || "")).origin;
    if (origin === location.origin || document.head.querySelector(`link[rel=preconnect][data-host="${origin}"]`)) return;
    const link = document.createElement("link");
    link.rel = "preconnect"; link.href = origin; link.dataset.host = origin;
    document.head.append(link);
  } catch { /* 非法地址就不预热 */ }
}

async function api(path, options) {
  const response = await fetch(path, { credentials: "same-origin", ...options });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const failure = new Error(body.message || `请求失败 (${response.status})`);
    failure.code = body.code || ""; failure.status = response.status;
    if (failure.code === "UNAUTHENTICATED" && path !== "/api/auth/me") notifySessionExpired();
    throw failure;
  }
  return body;
}

let toastTimer = null;
function showToast(message, error = false) {
  let toast = document.querySelector(".toast");
  if (!toast) { toast = document.createElement("div"); toast.className = "toast"; toast.setAttribute("role", "status"); document.body.appendChild(toast); }
  toast.classList.toggle("error", error); toast.setAttribute("aria-live", error ? "assertive" : "polite"); toast.textContent = message;
  requestAnimationFrame(() => toast.classList.add("show")); clearTimeout(toastTimer); toastTimer = setTimeout(() => toast.classList.remove("show"), 2600);
}

/* ---------- 登录提示：回跳结果、跳转进行中、授权中断 ---------- */
const LOGIN_PENDING_KEY = "image-bed.login-pending";
const AUTH_ERROR_MESSAGES = {
  state: "登录校验已失效，请重新使用 GitHub 登录",
  allowed: "该 GitHub 账号没有上传权限，请联系管理员添加后重试",
  oauth: "GitHub 授权失败，请重新登录",
  config: "站点登录配置缺失，请联系管理员",
};
let loginJustCompleted = false;

function handleAuthResult() {
  const params = new URLSearchParams(location.search);
  const result = params.get("auth");
  if (!result) {
    let startedAt = 0;
    try { startedAt = Number(sessionStorage.getItem(LOGIN_PENDING_KEY) || 0); } catch {}
    // 点了登录但没带回跳参数（在 GitHub 页取消或回跳丢失），给出可重试的提示
    if (startedAt && Date.now() - startedAt < 5 * 60 * 1000) showToast("GitHub 登录未完成，请重新点击登录", true);
    try { sessionStorage.removeItem(LOGIN_PENDING_KEY); } catch {}
    return;
  }
  try { sessionStorage.removeItem(LOGIN_PENDING_KEY); } catch {}
  history.replaceState(null, "", location.pathname + location.hash);
  if (result === "success") loginJustCompleted = true;
  else showToast(AUTH_ERROR_MESSAGES[params.get("reason")] || "登录失败，请重试", true);
}

document.addEventListener("click", (event) => {
  const link = event.target.closest?.('a[href="/api/auth/login"]');
  if (!link) return;
  try { sessionStorage.setItem(LOGIN_PENDING_KEY, String(Date.now())); } catch {}
  showToast("正在跳转 GitHub 授权，请在新页面确认…");
});
function focusableIn(container) { return container ? [...container.querySelectorAll("button, a[href], input, select, textarea, [tabindex]:not([tabindex='-1'])")].filter((node) => !node.disabled && !node.hidden && node.offsetParent !== null) : []; }
function trapFocus(container, event) {
  if (event.key !== "Tab") return false;
  const nodes = focusableIn(container); if (!nodes.length) return false;
  const index = nodes.indexOf(document.activeElement); const next = event.shiftKey ? (index <= 0 ? nodes.length - 1 : index - 1) : (index === nodes.length - 1 ? 0 : index + 1);
  event.preventDefault(); nodes[next].focus(); return true;
}

// 非阻塞确认弹框，返回 Promise<boolean>
function confirmAsync(message) {
  return new Promise((resolve) => {
    const modal = $("confirm-modal"), msgEl = modal?.querySelector(".confirm-message"), yesBtn = $("confirm-yes"), noBtn = $("confirm-no");
    if (!modal || !msgEl || !yesBtn || !noBtn) { resolve(false); return; }
    const opener = document.activeElement; msgEl.textContent = message; modal.classList.remove("hidden"); modal.setAttribute("aria-hidden", "false"); noBtn.focus();
    const clean = () => { modal.classList.add("hidden"); modal.setAttribute("aria-hidden", "true"); yesBtn.removeEventListener("click", onYes); noBtn.removeEventListener("click", onNo); modal.querySelector(".confirm-backdrop")?.removeEventListener("click", onNo); document.removeEventListener("keydown", onKey); opener?.focus?.(); };
    const onYes = () => { clean(); resolve(true); }, onNo = () => { clean(); resolve(false); };
    const onKey = (e) => { if (e.key === "Escape") { e.preventDefault(); onNo(); } else trapFocus(modal, e); };
    yesBtn.addEventListener("click", onYes); noBtn.addEventListener("click", onNo); modal.querySelector(".confirm-backdrop")?.addEventListener("click", onNo); document.addEventListener("keydown", onKey);
  });
}

async function copyText(text, button, recordPath, kind = "内容") {
  if (button?.disabled) return;
  if (button) button.disabled = true;
  try {
    if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(text);
    else { const input = document.createElement("textarea"); input.value = text; input.style.position = "fixed"; input.style.opacity = "0"; document.body.append(input); input.select(); if (!document.execCommand("copy")) throw new Error("复制失败"); input.remove(); }
    showToast(`${kind}已复制`);
    if (recordPath) api("/api/links", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ path: recordPath }) }).catch(() => {});
  } catch { showToast("复制失败，请检查剪贴板权限"); }
  finally { if (button) { button.disabled = false; button.classList.add("copied"); setTimeout(() => button.classList.remove("copied"), 700); } }
}

/* ---------- 账户 ---------- */
const SESSION_CACHE_KEY = "image-bed.session-hint";
function avatarFallback(login) { return `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="32" fill="#e0e7ff"/><text x="32" y="39" text-anchor="middle" font-family="Arial,sans-serif" font-size="26" font-weight="700" fill="#4338ca">${(login || "?")[0].toUpperCase()}</text></svg>`)}`; }
function updateQuotaDisplay(remaining, limit) { const el = $("quota-status"); if (el && Number.isFinite(remaining)) { el.hidden = false; el.textContent = `今日剩余 ${remaining} / ${limit} 张`; } }
async function loadQuota() { try { const data = await api("/api/quota"); updateQuotaDisplay(data.remaining, data.limit); } catch { const el = $("quota-status"); if (el) { el.hidden = false; el.textContent = "今日额度暂不可用"; } } }

function renderLoggedOut(label = "登录") {
  state.loggedIn = false;
  state.login = null;
  $("account").innerHTML = `<a class="primary-button" href="/api/auth/login">${escapeHtml(label)}</a>`;
  $("upload-cta").classList.remove("hidden");
  $("upload-panel").classList.add("hidden");
  $("settings-panel").classList.add("hidden");
  const accountInfo = $("settings-account-info"); if (accountInfo) accountInfo.textContent = "尚未登录。";
  ["select-mode", "select-all", "delete-selected", "select-exit"].forEach((id) => $(id)?.classList.add("hidden"));
  if (state.tab === "gallery") { $("gallery").innerHTML = ""; $("gallery-login").classList.remove("hidden"); }
}

let sessionExpiredNotified = false;
function notifySessionExpired() {
  localStorage.removeItem(SESSION_CACHE_KEY);
  if (sessionExpiredNotified) return;
  sessionExpiredNotified = true;
  renderLoggedOut("重新登录");
  showToast("登录状态已过期，请重新使用 GitHub 登录", true);
}

function renderLoggedIn(login, avatarUrl, boot = null) {
  state.loggedIn = true;
  state.login = login;
  sessionExpiredNotified = false;
  const account = $("account");
  account.classList.remove("hidden");
  const showingLoginPrompt = !$("gallery-login").classList.contains("hidden");
  const safeAvatar = safeRemoteUrl(avatarUrl) || avatarFallback(login);
  account.innerHTML = `<button id="account-toggle" class="account-toggle" aria-label="账户菜单" aria-haspopup="true" aria-expanded="false"><img class="account-avatar" alt="${escapeHtml(login)}"><span class="account-name">@${escapeHtml(login)}</span></button>`;
  const imgEl = account.querySelector("img.account-avatar");
  if (imgEl) { imgEl.src = safeAvatar; imgEl.onerror = () => { imgEl.src = avatarFallback(login); imgEl.onerror = null; }; }
  $("upload-cta").classList.add("hidden");
  $("upload-panel").classList.remove("hidden");
  const toggle = $("account-toggle");
  toggle.onclick = (event) => { event.stopPropagation(); const panel = $("settings-panel"); const opening = panel.classList.contains("hidden"); panel.classList.toggle("hidden"); toggle.setAttribute("aria-expanded", String(opening)); if (opening) { state.settingsOpener = toggle; $("setting-hero-url")?.focus(); loadBuildInfo(); } else toggle.focus(); };
  const accountInfo = $("settings-account-info"); if (accountInfo) accountInfo.textContent = `已以 @${login} 身份登录`;
  $("logout").onclick = async () => {
    const button = $("logout");
    if (button) button.disabled = true;
    localStorage.removeItem(SESSION_CACHE_KEY);
    invalidateGalleryCache();
    try { await api("/api/auth/logout", { method: "POST" }); showToast("已退出登录"); }
    catch (cause) { showToast(cause.code === "LOGOUT_FAILED" ? "服务端会话吊销失败，本地已退出登录" : `退出登录失败：${cause.message}`, true); }
    renderLoggedOut();
  };
  if (loginJustCompleted) { loginJustCompleted = false; showToast(`GitHub 登录成功，当前账号 @${login}`); }
  // 设置与背景图由 loadAccount 随 /api/auth/me 一次性落地，这里只补额度显示
  if (boot?.quota) updateQuotaDisplay(boot.quota.remaining, boot.quota.limit);
  else if (!boot?.pending) loadQuota();
  if (state.tab === "gallery" && (showingLoginPrompt || !$("gallery").children.length)) { $("gallery-login").classList.add("hidden"); loadGallery(); }
}

// 构建版本：EdgeOne 部署有几分钟延迟，用它判断线上是不是刚推的那一版
let buildLoaded = false;
async function loadBuildInfo() {
  if (buildLoaded) return;
  buildLoaded = true;
  const box = $("settings-build");
  if (!box) return;
  try {
    // 走 edgeone.json 下发的浏览器缓存（max-age=120）：Pages 源站首字节要 2–6 秒，
    // 每次打开面板都打穿缓存的话，这行小字会卡半天。判断"这次部署生效没"仍用部署日志与 /api/health
    const response = await fetch("/version.json");
    if (!response.ok) return;
    const build = await response.json();
    const time = new Date(build.time).toLocaleString("zh-CN", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
    box.textContent = `构建 ${build.short} · ${time} · ${build.branch}`;
    box.title = `${build.message || ""}\n内容指纹 ${build.fingerprint}`;
    box.hidden = false;
  } catch { /* 版本文件读不到就不占地方 */ }
}

async function loadAccount() {
  const account = $("account");
  // 乐观渲染：按上次会话提示立即展示登录态，后台再向服务端确认
  let hint = null;
  try { hint = JSON.parse(localStorage.getItem(SESSION_CACHE_KEY) || "null"); } catch {}
  if (hint?.login) renderLoggedIn(hint.login, hint.avatarUrl, { pending: true });
  else account.innerHTML = '<span class="account-loading" role="status">检查登录状态…</span>';
  try {
    const data = await api("/api/auth/me");
    // 设置（含背景图、限额）对访客和管理员都随这一条响应到达，首屏只此一次站点状态请求
    if (data.settings) applySettingsPayload(data);
    if (data.authenticated) {
      localStorage.setItem(SESSION_CACHE_KEY, JSON.stringify({ login: data.login, avatarUrl: data.avatar_url }));
      renderLoggedIn(data.login, data.avatar_url, data);
      refreshPartitions(); // 登录确认后轻量拉取分区列表，首页下拉立即可用
    } else {
      localStorage.removeItem(SESSION_CACHE_KEY);
      // 上次会话已失效：只切换为未登录界面，不再整页 reload（reload 会吞掉提示且放大故障）
      renderLoggedOut(hint ? "重新登录" : "登录");
      if (hint) showToast("登录状态已过期，请重新使用 GitHub 登录", true);
    }
  } catch (error) {
    loadSettings(); // me 没带回设置（状态存储故障）时补拉一次，背景图和限额不至于整页消失
    if (hint) {
      renderLoggedOut("重新登录");
      showToast(`登录状态暂时无法确认：${error.message}`, true);
    } else {
      account.innerHTML = '<a class="primary-button" href="/api/auth/login">登录</a>';
      // 未登录访问时 /api/auth/me 失败属常见（状态存储不可用），提示但不打扰
      if (error.status >= 500) showToast(`登录状态检查暂不可用：${error.message}`, true);
      console.warn("auth/me:", error.message);
    }
  }
}

// 轻量刷新分区列表：history 接口的 partitions 由全量列表计算，最小分页即可拿到完整分区名
async function refreshPartitions() {
  try {
    const data = await api("/api/history?page=1&per_page=4");
    if (Array.isArray(data.partitions) && data.partitions.length) { state.partitions = data.partitions; updatePartitionUi(); }
  } catch { /* 分区拉取失败不影响上传，图片库打开时会再取 */ }
}

// 背景图缓存：图片字节存 IndexedDB，按 URL 比对，只有设置变化时才重新下载
const HERO_DB = "image-bed-cache";
function heroDb() { return new Promise((resolve, reject) => { const open = indexedDB.open(HERO_DB, 1); open.onupgradeneeded = () => open.result.createObjectStore("kv"); open.onsuccess = () => resolve(open.result); open.onerror = () => reject(open.error); }); }
async function heroCacheGet(url) {
  try {
    const db = await heroDb();
    return await new Promise((resolve, reject) => { const tx = db.transaction("kv").objectStore("kv").get(url); tx.onsuccess = () => resolve(tx.result || null); tx.onerror = () => reject(tx.error); });
  } catch { return null; }
}
async function heroCachePut(url, blob) {
  try {
    const db = await heroDb();
    await new Promise((resolve, reject) => { const tx = db.transaction("kv", "readwrite").objectStore("kv").put(blob, url); tx.onsuccess = resolve; tx.onerror = reject; });
  } catch {}
}

async function heroCacheDelete(url) {
  if (!url) return;
  try { const db = await heroDb(); await new Promise((resolve) => { const tx = db.transaction("kv", "readwrite").objectStore("kv").delete(url); tx.onsuccess = resolve; tx.onerror = resolve; }); } catch {}
}

/* ---------- 玻璃下拉组件 ---------- */
const SORT_OPTIONS = [["newest", "最新优先"], ["oldest", "最早优先"], ["name", "按名称"]];
const SCOPE_OPTIONS = [["mine", "我的图片"], ["all", "全库图片"]];
function dropdownValue(root) { return root?.querySelector(".dropdown-trigger")?.dataset.value ?? ""; }
function renderDropdown(root, optionList, currentValue) {
  const trigger = root?.querySelector(".dropdown-trigger"), menu = root?.querySelector(".dropdown-menu");
  if (!trigger || !menu) return;
  const selected = optionList.find(([value]) => value === currentValue) || optionList[0];
  trigger.dataset.value = selected[0];
  trigger.querySelector(".dropdown-label").textContent = selected[1];
  menu.innerHTML = optionList.map(([value, label]) => `<li role="option" data-value="${escapeHtml(value)}" aria-selected="${value === selected[0]}">${escapeHtml(label)}</li>`).join("");
}
function wireDropdown(root, onChange) {
  if (!root) return;
  const trigger = root.querySelector(".dropdown-trigger"), menu = root.querySelector(".dropdown-menu");
  const close = () => { root.classList.remove("open"); trigger.setAttribute("aria-expanded", "false"); };
  trigger.onclick = (event) => { event.stopPropagation(); const open = !root.classList.contains("open"); document.querySelectorAll(".dropdown.open").forEach((node) => node !== root && node.classList.remove("open")); root.classList.toggle("open", open); trigger.setAttribute("aria-expanded", String(open)); };
  trigger.onkeydown = (event) => { if (event.key === "ArrowDown" && !root.classList.contains("open")) { event.preventDefault(); trigger.click(); } };
  menu.onclick = (event) => { const item = event.target.closest("li[data-value]"); if (!item) return; renderDropdown(root, [...menu.querySelectorAll("li")].map((li) => [li.dataset.value, li.textContent]), item.dataset.value); close(); onChange?.(item.dataset.value); };
  document.addEventListener("click", (event) => { if (!root.contains(event.target)) close(); });
  document.addEventListener("keydown", (event) => { if (event.key === "Escape" && root.classList.contains("open")) { close(); trigger.focus(); } });
}

/* ---------- 设置面板分组 ---------- */
function showSettingsTab(name) {
  for (const tab of document.querySelectorAll(".settings-tab")) { const active = tab.dataset.settingsTab === name; tab.classList.toggle("active", active); tab.setAttribute("aria-selected", String(active)); }
  for (const page of document.querySelectorAll(".settings-page")) page.classList.toggle("hidden", page.dataset.settingsPage !== name);
}
for (const tab of document.querySelectorAll(".settings-tab")) tab.onclick = () => showSettingsTab(tab.dataset.settingsTab);

/* ---------- 站点设置（背景图） ---------- */
function applyHeroBlur(px) { document.documentElement.style.setProperty("--hero-blur", `${Math.min(40, Math.max(0, Number(px) || 0))}px`); }
const HERO_HINT_KEY = "image-bed.hero-hint";
function saveHeroHint(url, blur) { try { if (url) localStorage.setItem(HERO_HINT_KEY, JSON.stringify({ url, blur })); else localStorage.removeItem(HERO_HINT_KEY); } catch {} }
function applyHero(url, blob) {
  state.heroUrl = url;
  document.body.classList.toggle("has-hero", Boolean(url));
  if (activeHeroObjectUrl) { URL.revokeObjectURL(activeHeroObjectUrl); activeHeroObjectUrl = null; }
  $("bg").style.backgroundImage = "";
  if (url && blob) { activeHeroObjectUrl = URL.createObjectURL(blob); $("bg").style.backgroundImage = `url("${activeHeroObjectUrl}")`; }
  else if (url) $("bg").style.backgroundImage = `url("${url}")`;
  else { delete document.documentElement.dataset.hero; document.documentElement.style.removeProperty("--hero-url"); }
  $("hero-remove").hidden = !url;
}

// 背景图对所有访客生效（GET /api/settings 公开）；优先取浏览器 IndexedDB 缓存，
// 未命中再 fetch（受 CORS 限制）；fetch 失败时降级为直接使用远程 URL 作 CSS 背景
async function loadHero(urlOverride) {
  const requestId = ++state.heroRequest;
  try {
    let url = urlOverride, blur = 20;
    if (urlOverride === undefined) {
      const settings = (await api("/api/settings")).settings || {};
      url = settings.hero_background_url || null;
      blur = Number(settings.hero_blur ?? 20);
      applyHeroBlur(Number.isFinite(blur) ? blur : 20);
      saveHeroHint(url, Number.isFinite(blur) ? blur : 20);
    }
    if (requestId !== state.heroRequest) return;
    if (!url) { applyHero(null); return; }
    applyHero(url, null); // 先以远程 URL 直接上屏，不等整图下载完成
    const cached = await heroCacheGet(url);
    if (requestId !== state.heroRequest) return;
    if (cached) { applyHero(url, cached); return; }
    try {
      const response = await fetch(url);
      if (!response.ok) throw new Error("背景图读取失败");
      const blob = await response.blob();
      if (requestId !== state.heroRequest) return;
      applyHero(url, blob);
      heroCachePut(url, blob);
    } catch { /* 远程 URL 已上屏，缓存失败可忽略 */ }
  } catch { if (requestId === state.heroRequest && !state.heroUrl) applyHero(null); }
}

async function loadSettings() {
  try { applySettingsPayload(await api("/api/settings")); }
  catch { /* 设置读取失败不阻断页面 */ }
}

// 设置面板与首屏共用一套渲染：数据可能来自 /api/settings，也可能来自 /api/auth/me 的附带字段
function applySettingsPayload(data) {
  const s = data.settings || {};
  $("setting-hero-url").value = s.hero_background_url || "";
  state.isAdmin = data.is_admin === true;
  const scopeDropdown = $("gallery-scope");
  if (scopeDropdown) {
    scopeDropdown.classList.toggle("hidden", !state.isAdmin);
    renderDropdown(scopeDropdown, SCOPE_OPTIONS, state.galleryScope || "mine");
  }
  state.allowedUsers = state.isAdmin && Array.isArray(s.allowed_users) ? [...s.allowed_users] : [];
  // 名单改由环境变量提供时（公开仓库里不再存名单），面板切成只读并告诉管理员去哪改
  state.allowlistLocked = data.allowed_users_managed_by_env === true;
  renderAllowedUsers();
  const usersTab = $("settings-tab-users"); if (usersTab) usersTab.classList.toggle("hidden", !state.isAdmin);
  const statsTab = $("tab-stats"); if (statsTab) statsTab.classList.toggle("hidden", !state.isAdmin);
  const appearanceTab = $("settings-tab-appearance"); if (appearanceTab) appearanceTab.classList.toggle("hidden", !state.isAdmin);
  const storageTab = $("settings-tab-storage"); if (storageTab) storageTab.classList.toggle("hidden", !state.isAdmin);
  if (!state.isAdmin) showSettingsTab("partitions");
  state.partitionConfig = s.partition_config || {}; renderPartitionConfig();
  const savedBlur = Number.isFinite(Number(s.hero_blur)) && s.hero_blur !== undefined && s.hero_blur !== null ? Number(s.hero_blur) : 20;
  $("setting-hero-blur").value = savedBlur; $("hero-blur-value").textContent = savedBlur; applyHeroBlur(savedBlur);
  loadHero(s.hero_background_url || null); // 背景图随设置一起落地，不再单独打一次 /api/settings
  $("setting-accelerator-url").value = s.accelerator_base_url || "";
  preconnectOrigin(s.accelerator_base_url);
  $("setting-daily-limit").value = s.daily_upload_limit ?? data.defaults.daily_upload_limit;
  $("setting-max-size").value = s.max_file_mb ?? data.defaults.max_file_mb;
  const hint = `PNG、JPG、GIF、WebP、MP4，单张最大 ${Math.round(s.max_file_mb ?? data.defaults.max_file_mb)} MB`;
  $("dropzone-hint").textContent = hint;
}

function renderAllowedUsers() {
  const list = $("allowed-users-list");
  if (!list) return;
  const addRow = $("add-user-row");
  if (addRow) addRow.hidden = state.allowlistLocked === true;
  const hint = list.parentElement.querySelector("[data-allowlist-hint]");
  if (hint) hint.hidden = state.allowlistLocked !== true;
  if (state.allowlistLocked === true) {
    list.innerHTML = (state.allowedUsers || []).length ? state.allowedUsers.map((name) => `<div class="allowed-user-row"><span class="partition-name">${escapeHtml(name)}</span></div>`).join("") : '<p class="field-hint">环境变量里还没有其他用户，目前只有管理员可上传。</p>';
    return;
  }
  list.innerHTML = (state.allowedUsers || []).length ? (state.allowedUsers || []).map((name, index) => `<div class="allowed-user-row"><span class="partition-name">${escapeHtml(name)}</span><button type="button" class="link-button" data-remove-user="${index}" aria-label="移除 ${escapeHtml(name)}">移除</button></div>`).join("") : '<p class="field-hint">暂无其他用户。添加后对方用 GitHub 登录即可上传。</p>';
  list.querySelectorAll("[data-remove-user]").forEach((button) => button.onclick = () => { state.allowedUsers.splice(Number(button.dataset.removeUser), 1); renderAllowedUsers(); });
}
function addUserToAllowlist() {
  const input = $("setting-new-user");
  if (!input) return;
  const name = input.value.trim();
  if (!name) return;
  if ((state.allowedUsers || []).some((existing) => existing.toLowerCase() === name.toLowerCase())) { input.value = ""; return; }
  state.allowedUsers = [...(state.allowedUsers || []), name];
  input.value = "";
  renderAllowedUsers();
}
function readPartitionConfigFromUi() {
  const config = {};
  for (const checkbox of document.querySelectorAll("#partition-config-list input[type=checkbox][data-partition]")) config[checkbox.dataset.partition] = { compress: !checkbox.checked };
  return config;
}

async function saveSettings() {
  const errorEl = $("setting-hero-error"), acceleratorError = $("setting-accelerator-error"), storageError = $("setting-storage-error");
  errorEl.hidden = true; acceleratorError.hidden = true; storageError.hidden = true;
  const heroUrl = $("setting-hero-url").value.trim();
  const acceleratorUrl = $("setting-accelerator-url").value.trim().replace(/\/+$/, "");
  $("setting-accelerator-url").value = acceleratorUrl;
  const saveButton = $("setting-save"); if (saveButton.disabled) return; saveButton.disabled = true;
  if (heroUrl && !safeRemoteUrl(heroUrl)) { errorEl.textContent = "需要有效的 https:// 图片地址"; errorEl.hidden = false; showSettingsTab("appearance"); saveButton.disabled = false; return; }
  const dailyLimit = Number($("setting-daily-limit").value), maxFileMb = Number($("setting-max-size").value), heroBlur = Number($("setting-hero-blur").value);
  if (!Number.isFinite(heroBlur) || heroBlur < 0 || heroBlur > 40) { errorEl.textContent = "背景模糊度需在 0–40 px 之间"; errorEl.hidden = false; showSettingsTab("appearance"); saveButton.disabled = false; return; }
  if (acceleratorUrl && !/^https:\/\/[^/]+$/.test(acceleratorUrl)) { acceleratorError.textContent = "需要 https:// 开头的域名根地址"; acceleratorError.hidden = false; showSettingsTab("storage"); saveButton.disabled = false; return; }
  if (!Number.isInteger(dailyLimit) || dailyLimit < 1 || dailyLimit > 10000) { storageError.textContent = "每日上传上限需为 1–10000 的整数"; storageError.hidden = false; showSettingsTab("storage"); saveButton.disabled = false; return; }
  if (!Number.isFinite(maxFileMb) || maxFileMb < 1 || maxFileMb > 20) { storageError.textContent = "单张大小上限需为 1–20 MB（jsDelivr 分发上限）"; storageError.hidden = false; showSettingsTab("storage"); saveButton.disabled = false; return; }
  try {
    const previousHeroUrl = state.heroUrl;
    const payload = { hero_background_url: heroUrl, hero_blur: heroBlur, accelerator_base_url: acceleratorUrl, daily_upload_limit: dailyLimit, max_file_mb: maxFileMb, partition_config: readPartitionConfigFromUi() };
    // 名单由环境变量管理时不发送该字段，否则后端会回 ALLOWLIST_MANAGED_BY_ENV
    if (!state.allowlistLocked) payload.allowed_users = state.allowedUsers;
    const data = await api("/api/settings", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
    if (previousHeroUrl && previousHeroUrl !== data.settings.hero_background_url) heroCacheDelete(previousHeroUrl);
    await loadHero(data.settings.hero_background_url || null); invalidateGalleryCache(); showToast("设置已保存");
    state.partitionConfig = data.settings.partition_config || state.partitionConfig; renderPartitionConfig();
    if (Array.isArray(data.settings.allowed_users)) { state.allowedUsers = [...data.settings.allowed_users]; renderAllowedUsers(); }
    saveHeroHint(data.settings.hero_background_url || null, Number.isFinite(Number(data.settings.hero_blur)) ? Number(data.settings.hero_blur) : heroBlur);
    $("setting-daily-limit").value = data.settings.daily_upload_limit; $("setting-max-size").value = data.settings.max_file_mb;
    $("dropzone-hint").textContent = `PNG、JPG、GIF、WebP、MP4，单张最大 ${Math.round(data.settings.max_file_mb)} MB`;
  } catch (error) { errorEl.textContent = error.message; errorEl.hidden = false; showToast(error.message || "设置保存失败", true); }
  finally { saveButton.disabled = false; }
}

let storageStatsRequest = 0;
let storageStatsLoaded = false;
let storageStatsData = null;
let storageStatsPage = 1;
const STORAGE_STATS_PER_PAGE = 6;

function formatSize(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return "—";
  if (bytes === 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  const i = Math.floor(Math.log(bytes) / Math.log(1024));
  return `${(bytes / Math.pow(1024, i)).toFixed(2)} ${units[i - 1]}`;
}

function renderStorageStats() {
  const container = $("storage-stats-content");
  if (!container || !storageStatsData) return;

  const data = storageStatsData;
  const monthlyCounts = data.monthlyCounts || {};
  const monthlySizes = data.monthlySizes || {};
  const allMonths = Object.keys(monthlyCounts).sort().reverse();

  const overviewHtml = `
    <div class="stats-overview">
      <div class="stat-card">
        <div class="stat-value">${(data.totalImages || 0).toLocaleString()}</div>
        <div class="stat-label">总图片数</div>
      </div>
      <div class="stat-card">
        <div class="stat-value">${formatSize(data.totalSize || 0)}</div>
        <div class="stat-label">仓库占用空间</div>
        <div class="stat-hint">含压缩后图片与缩略图</div>
      </div>
      <div class="stat-card">
        <div class="stat-value">${data.totalUsers || 0}</div>
        <div class="stat-label">上传用户数</div>
      </div>
    </div>
  `;

  let trendHtml = '';
  if (allMonths.length > 0) {
    const totalPages = Math.ceil(allMonths.length / STORAGE_STATS_PER_PAGE);
    const startIdx = (storageStatsPage - 1) * STORAGE_STATS_PER_PAGE;
    const pageMonths = allMonths.slice(startIdx, startIdx + STORAGE_STATS_PER_PAGE);
    const pageData = pageMonths.map(m => ({ month: m, count: monthlyCounts[m] || 0, size: monthlySizes[m] || 0 }));
    const maxCount = Math.max(...pageData.map(m => m.count), 1);

    const monthOptions = allMonths.map(m => `<option value="${m}">${m}</option>`).join('');

    trendHtml = `
      <div class="stats-trend">
        <div class="stats-trend-header">
          <h4>月度增长趋势</h4>
          <div class="stats-trend-controls">
            <span class="stats-trend-info">共 ${allMonths.length} 个月</span>
          </div>
        </div>
        <div class="trend-table-wrapper">
          <table class="trend-table">
            <thead>
              <tr>
                <th>月份</th>
                <th>新增图片</th>
                <th>新增大小</th>
                <th>图片趋势</th>
              </tr>
            </thead>
            <tbody>
              ${pageData.map(m => `
                <tr>
                  <td>${escapeHtml(m.month)}</td>
                  <td>${m.count.toLocaleString()}</td>
                  <td>${formatSize(m.size)}</td>
                  <td>
                    <div class="trend-bar">
                      <div class="trend-bar-fill" style="width: ${(m.count / maxCount * 100)}%"></div>
                      <span class="trend-bar-label">${m.count}</span>
                    </div>
                  </td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
        ${totalPages > 1 ? `
          <div class="stats-pager">
            <button class="ghost-button small" id="stats-prev" ${storageStatsPage <= 1 ? 'disabled' : ''}>上一页</button>
            <span class="stats-page-label">第 ${storageStatsPage} / ${totalPages} 页</span>
            <button class="ghost-button small" id="stats-next" ${storageStatsPage >= totalPages ? 'disabled' : ''}>下一页</button>
          </div>
        ` : ''}
      </div>
    `;
  } else {
    trendHtml = '<div class="stats-empty">暂无历史数据</div>';
  }

  container.innerHTML = overviewHtml + trendHtml;

  const prevBtn = $("stats-prev");
  const nextBtn = $("stats-next");
  if (prevBtn) prevBtn.onclick = () => { storageStatsPage--; renderStorageStats(); };
  if (nextBtn) nextBtn.onclick = () => { storageStatsPage++; renderStorageStats(); };
}

async function loadStorageStats(forceReload = false) {
  const container = $("storage-stats-content");
  if (!container) return;
  if (storageStatsLoaded && !forceReload) return;
  const requestId = ++storageStatsRequest;
  try {
    container.innerHTML = '<div class="skeleton" style="height:200px"></div>';
    const data = await api("/api/admin/usage");
    if (requestId !== storageStatsRequest) return;
    storageStatsData = data;
    storageStatsPage = 1;
    storageStatsLoaded = true;
    renderStorageStats();
  } catch (error) {
    if (requestId !== storageStatsRequest) return;
    container.innerHTML = `<div class="stats-error">加载统计数据失败：${escapeHtml(error.message)}</div>`;
  }
}

/* ---------- 主题（暗色模式） ---------- */
function applyTheme(theme) {
  const root = document.documentElement;
  if (["light", "dark"].includes(theme)) root.dataset.theme = theme;
  else root.removeAttribute("data-theme");
}
function initThemeToggle() {
  const toggle = $("setting-theme");
  if (!toggle) return;
  const stored = localStorage.getItem("image-bed.theme");
  toggle.value = ["system", "light", "dark"].includes(stored) ? stored : "system";
  applyTheme(toggle.value);
  toggle.addEventListener("change", (e) => { applyTheme(e.target.value); try { localStorage.setItem("image-bed.theme", e.target.value); } catch {} });
}

/* ---------- 上传（支持批量，并发 2） ---------- */
function setStatus(message, error = false) {
  const el = $("upload-status"); el.textContent = message; el.className = `status${error ? " error" : ""}`;
}

// 上传前本地压缩：长边压到 2560、WebP 质量 0.85（浏览器不支持 WebP 编码时退 JPEG），比原文件小才采用
// 分区配置 compress:false（保留原图）时跳过本地压缩，原图直接传输
async function compressForUpload(file) {
  const keepOriginal = (state.partitionConfig || {})[state.currentUploadPartition || "default"]?.compress === false;
  if (keepOriginal || file.type === "image/gif" || file.size < 200 * 1024) return file;
  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, 2560 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bitmap.width * scale); canvas.height = Math.round(bitmap.height * scale);
    canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close?.();
    let blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/webp", 0.85));
    if (!blob || blob.type !== "image/webp") blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.85));
    if (!blob || blob.size >= file.size) return file;
    const extension = blob.type === "image/webp" ? ".webp" : ".jpg";
    return new File([blob], file.name.replace(/\.\w+$/, "") + extension, { type: blob.type });
  } catch { return file; }
}

// 视频封面：截取开头一帧生成 WebP 作为缩略图上传（服务端无法转码视频）；失败返回 null，画廊退化为 video 元素本身
function makeVideoPoster(file) {
  return new Promise((resolve) => {
    const video = document.createElement("video");
    const url = URL.createObjectURL(file);
    const timeout = setTimeout(() => done(null), 8000);
    const done = (blob) => { clearTimeout(timeout); URL.revokeObjectURL(url); resolve(blob && blob.size ? blob : null); };
    video.muted = true; video.preload = "metadata"; video.src = url;
    video.onloadeddata = () => { try { video.currentTime = Math.min(0.1, (video.duration || 1) / 2); } catch { done(null); } };
    video.onseeked = () => { try { const canvas = document.createElement("canvas"); const scale = Math.min(1, 640 / Math.max(video.videoWidth, 1)); canvas.width = Math.round(video.videoWidth * scale); canvas.height = Math.round(video.videoHeight * scale); canvas.getContext("2d").drawImage(video, 0, 0, canvas.width, canvas.height); canvas.toBlob((blob) => done(blob), "image/webp", 0.7); } catch { done(null); } };
    video.onerror = () => done(null);
  });
}

// 原图预热（上传后、悬停卡片、大图翻页时静默触发 EdgeOne 边缘缓存与浏览器缓存）
const warmedOriginals = new Set();
function warmOriginalImage(url) {
  const safe = safeRemoteUrl(url);
  if (!safe || warmedOriginals.has(safe)) return;
  if (warmedOriginals.size > 200) warmedOriginals.clear();
  warmedOriginals.add(safe);
  const img = new Image();
  img.decoding = "async";
  img.src = safe;
}

// 直传成功与普通上传共用的结果渲染
function appendUploadResult(data) {
  const resultUrl = safeRemoteUrl(data.url);
  if (!resultUrl) return false;
  if (data.type !== "video") warmOriginalImage(resultUrl);
  const result = document.createElement("div"); result.className = "result";
  const preview = document.createElement(data.type === "video" ? "video" : "img");
  if (data.type === "video") { preview.muted = true; preview.playsInline = true; if (data.thumb) preview.poster = data.thumb; }
  preview.src = resultUrl; preview.alt = "已上传";
  const info = document.createElement("div"); info.className = "result-info";
  const urlText = document.createElement("span"); urlText.className = "url"; urlText.textContent = resultUrl;
  const actions = document.createElement("div"); actions.className = "result-actions";
  for (const [text, value, label] of [["🔗", resultUrl, "复制链接"], ["Ⓜ", data.markdown, "复制 Markdown"]]) { const button = document.createElement("button"); button.className = "icon-button"; button.dataset.copy = value || ""; button.title = label; button.ariaLabel = label; button.textContent = text; actions.append(button); }
  info.append(urlText, actions); result.append(preview, info);
  if (data.thumb_warning) { const note = document.createElement("p"); note.className = "result-note"; note.textContent = `原图已保存，但${data.thumb_warning}——可在 设置 › 存储 里检查补齐`; info.append(note); showToast(`原图已保存，但${data.thumb_warning}`, true); }
  $("upload-results").append(result);
  $("upload-results").querySelectorAll("[data-copy]:not([data-bound])").forEach((button) => { button.dataset.bound = 1; button.onclick = async () => copyText(button.dataset.copy, button); });
  return true;
}
function readAsBase64(blob) {
  return new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result).split(",")[1] || ""); reader.onerror = () => reject(new Error("读取文件失败")); reader.readAsDataURL(blob); });
}

/* ---------- 缩略图体检与浏览器端补齐 ----------
   存量老图缺缩略图时，图库会去下载几 MB 的原图。这里在浏览器把原图缩成 320px webp
   直接提交进仓库，再让服务端登记索引——边缘函数不必下载原图，也就不会撞函数时限。 */
const THUMB_MAX_EDGE = 320;
const thumbTask = { token: null, owner: "", repo: "", items: [], running: false };

function thumbCanvas(blob) {
  return createImageBitmap(blob)
    .then((bitmap) => {
      const scale = Math.min(1, THUMB_MAX_EDGE / Math.max(bitmap.width, bitmap.height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      bitmap.close?.();
      return canvas;
    })
    .catch(() => { throw new Error("浏览器无法解码这张图片"); });
}

async function makeThumbBlob(blob) {
  const canvas = await thumbCanvas(blob);
  const encoded = await new Promise((resolve) => canvas.toBlob(resolve, "image/webp", 0.65));
  if (!encoded) throw new Error("浏览器不支持导出 webp");
  return encoded;
}

const githubContentUrl = (path) => `https://api.github.com/repos/${thumbTask.owner}/${thumbTask.repo}/contents/${path.split("/").map(encodeURIComponent).join("/")}`;
const githubHeaders = () => ({ Accept: "application/vnd.github+json", Authorization: `Bearer ${thumbTask.token}`, "X-GitHub-Api-Version": "2022-11-28" });

async function putThumbFile(path, content) {
  const existing = await fetch(githubContentUrl(path), { headers: githubHeaders() });
  // 文件已在仓库但索引没记下（上次登记失败/老图手工补的）：同样登记，索引才会指向它
  if (existing.status === 200) return { commit: (await existing.json().catch(() => ({})))?.commit?.sha || null, existed: true };
  if (existing.status !== 404) throw new Error(`检查缩略图失败 (${existing.status})`);
  const response = await fetch(githubContentUrl(path), { method: "PUT", headers: { ...githubHeaders(), "content-type": "application/json" }, body: JSON.stringify({ message: `chore: thumb ${path.split("/").pop()}`, content, branch: "main" }) });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.message || `提交缩略图失败 (${response.status})`);
  return { commit: body.commit?.sha || null, existed: false };
}

function thumbPanel() {
  const box = $("thumb-check");
  if (!box) return null;
  box.hidden = false;
  return box;
}

function renderThumbCheck(data) {
  const box = thumbPanel(); if (!box) return;
  const items = data.missing || [];
  thumbTask.items = items.map((item) => ({ ...item, status: "待补齐", note: "" }));
  const rows = thumbTask.items.map((item, index) => `<li data-thumb-row="${index}"><span class="thumb-path">${escapeHtml(item.path)}</span><span class="thumb-size">${item.bytes ? `${(item.bytes / 1048576).toFixed(1)} MB` : "未知大小"}</span><span class="thumb-state">${escapeHtml(item.status)}</span></li>`).join("");
  box.innerHTML = `<p class="field-hint">共 ${data.total} 张图，缺缩略图 <strong>${items.length}</strong> 张${items.length ? `（合计约 ${(data.missingBytes / 1048576).toFixed(0)} MB 原图会被图库直接下载）` : "，图库已经是轻量的。"}</p>${items.length ? `<ul class="thumb-list">${rows}</ul><button id="thumb-fix" class="ghost-button small" type="button">开始补齐（在浏览器里生成）</button>` : ""}`;
  const fix = $("thumb-fix");
  if (fix) fix.onclick = runThumbFix;
}

function updateThumbRow(index, status, note = "") {
  const item = thumbTask.items[index]; if (item) { item.status = status; item.note = note; }
  const row = document.querySelector(`[data-thumb-row="${index}"]`);
  if (row) { const cell = row.querySelector(".thumb-state"); cell.textContent = status; if (note) cell.title = note; }
}

async function runThumbFix() {
  if (thumbTask.running) return;
  thumbTask.running = true;
  const button = $("thumb-fix");
  const setButton = (text, disabled) => { if (!button) return; button.disabled = disabled; button.textContent = text; };
  if (button) button.onclick = () => { thumbTask.running = false; setButton("正在停止…", true); };
  setButton("停止补齐", false);
  let done = 0;
  for (let index = 0; index < thumbTask.items.length; index += 1) {
    const item = thumbTask.items[index];
    if (["已完成", "已存在", "无需缩略图"].includes(item.status)) continue;
    if (!thumbTask.running) { updateThumbRow(index, "已停止"); continue; }
    try {
      updateThumbRow(index, "下载原图…");
      const response = await fetch(item.url);
      if (!response.ok) throw new Error(`原图下载失败 (${response.status})`);
      const source = await response.blob();
      updateThumbRow(index, "生成中…");
      const thumbBlob = await makeThumbBlob(source);
      if (thumbBlob.size >= source.size) { updateThumbRow(index, "无需缩略图", "原图已经比缩略图小"); continue; }
      updateThumbRow(index, "提交中…");
      const put = await putThumbFile(item.thumb, await readAsBase64(thumbBlob));
      if (!put.commit) throw new Error("GitHub 未返回缩略图提交号");
      await api("/api/admin/thumbnails", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "register", path: item.path, thumb: item.thumb, bytes: item.bytes || source.size, thumb_commit: put.commit }) });
      updateThumbRow(index, put.existed ? "已存在" : "已完成");
      done += 1;
    } catch (cause) {
      updateThumbRow(index, "失败", cause.message);
    }
    setButton(`停止补齐（已补 ${done}/${thumbTask.items.length}）`, false);
  }
  const left = thumbTask.items.filter((item) => !["已完成", "已存在", "无需缩略图"].includes(item.status)).length;
  thumbTask.running = false;
  if (left) setButton(`继续补齐（剩 ${left} 张）`, false);
  else setButton(`补齐结束（新补 ${done} 张）`, true);
  if (done) { invalidateGalleryCache(); showToast(`已补齐 ${done} 张缩略图，重新打开图片库即可生效`); }
}

async function checkThumbnails() {
  const button = $("thumb-scan"); if (button.disabled) return;
  button.disabled = true; button.textContent = "检查中…";
  const box = thumbPanel(); if (box) box.hidden = true;
  try {
    const data = await api("/api/admin/thumbnails", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "scan", with_token: true }) });
    thumbTask.token = data.token || null; thumbTask.owner = data.owner || ""; thumbTask.repo = data.repo || "";
    if (data.missing?.length && !thumbTask.token) { box && (box.innerHTML = '<p class="status error">服务端未返回写入凭证，无法自动补齐。</p>'); return; }
    renderThumbCheck(data);
  } catch (cause) {
    if (box) box.innerHTML = `<p class="status error">${escapeHtml(cause.message)}</p>`;
  } finally {
    if (button.isConnected) { button.disabled = false; button.textContent = "检查缩略图"; }
  }
}

// 大文件直传 GitHub：EdgeOne 函数请求体上限 6MB，超过安全线的载荷（视频一律；图片压缩后仍超 5MB 时）
// 由浏览器持短期安装令牌直接 PUT 到 GitHub API（≤20MB），函数只签发凭证与登记
const DIRECT_EXT = { "video/mp4": "mp4", "image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp" };
async function uploadDirect(file, done, total) {
  if (file.size > 20 * 1048576) { $("upload-results").insertAdjacentHTML("beforeend", `<div class="result failed"><span class="url error">${escapeHtml(file.name)}：文件不能超过 20 MB（jsDelivr 单文件分发上限）</span></div>`); return false; }
  try {
    setStatus(`正在获取上传凭证（${done + 1}/${total}）……`);
    const session = await api("/api/upload/token", { method: "POST" });
    const extension = DIRECT_EXT[file.type] || "bin";
    const stamp = new Date().toISOString().replace(/[-:TZ.]/g, "").slice(0, 14);
    const name = `${stamp}-${Math.random().toString(36).slice(2, 10)}.${extension}`;
    const partition = state.currentUploadPartition || "";
    const partitionPrefix = partition ? `${partition}/` : "";
    const now = new Date(); const year = now.getUTCFullYear(); const month = String(now.getUTCMonth() + 1).padStart(2, "0");
    const path = `images/${partitionPrefix}${year}/${month}/${name}`;
    const githubUrl = (p) => `https://api.github.com/repos/${session.owner}/${session.repo}/contents/${p.split("/").map(encodeURIComponent).join("/")}`;
    const putGithub = (apiPath, content, message) => new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest(); xhr.open("PUT", githubUrl(apiPath)); xhr.responseType = "json";
      xhr.setRequestHeader("Accept", "application/vnd.github+json");
      xhr.setRequestHeader("Authorization", `Bearer ${session.token}`);
      xhr.setRequestHeader("X-GitHub-Api-Version", "2022-11-28");
      xhr.upload.onprogress = (event) => { if (event.lengthComputable && content.length > 4 * 1048576) setStatus(`${file.name} 直传中 ${((event.loaded / 1048576) * 0.75).toFixed(1)}/${((event.total / 1048576) * 0.75).toFixed(1)} MB（${done + 1}/${total}）`); };
      xhr.onload = () => (xhr.status >= 200 && xhr.status < 300) ? resolve(xhr.response) : reject(new Error(xhr.response?.message || `GitHub 直传失败 (${xhr.status})`));
      xhr.onerror = () => reject(new Error("网络错误"));
      xhr.send(JSON.stringify({ message, content, branch: "main" }));
    });
    setStatus(`${file.name} 正在直传 GitHub（${done + 1}/${total}）……`);
    const uploaded = await putGithub(path, await readAsBase64(file), `chore: upload ${name}`);
    const commitSha = uploaded?.commit?.sha || null;
    let thumbPath = null;
    let thumbCommitSha = null;
    if (file.type === "video/mp4") {
      const posterBlob = await makeVideoPoster(file);
      if (posterBlob) {
        setStatus(`正在上传视频封面（${done + 1}/${total}）……`);
        const posterBase64 = await readAsBase64(posterBlob);
        if (posterBase64) { thumbPath = `.thumbnails/${partitionPrefix}${year}/${month}/${name}`; try { const poster = await putGithub(thumbPath, posterBase64, `chore: thumb ${name}`); thumbCommitSha = poster?.commit?.sha || commitSha; } catch { thumbPath = null; } }
      }
    } else {
      try {
        const thumbBlob = await makeThumbBlob(file);
        if (thumbBlob && thumbBlob.size > 0 && thumbBlob.size < file.size) {
          setStatus(`正在上传缩略图（${done + 1}/${total}）……`);
          const thumbBase64 = await readAsBase64(thumbBlob);
          if (thumbBase64) { thumbPath = `.thumbnails/${partitionPrefix}${year}/${month}/${name}`; try { const thumbRes = await putGithub(thumbPath, thumbBase64, `chore: thumb ${name}`); thumbCommitSha = thumbRes?.commit?.sha || commitSha; } catch { thumbPath = null; } }
        }
      } catch {}
    }
    const data = await api("/api/upload/finalize", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ path, partition, bytes: file.size, thumb_path: thumbPath, commit_sha: commitSha, thumb_commit_sha: thumbCommitSha }) });
    if (!appendUploadResult(data)) throw new Error("服务端返回了无效地址");
    updateQuotaDisplay(session.daily_remaining, Number($("setting-daily-limit").value) || 100);
    return true;
  } catch (error) {
    $("upload-results").insertAdjacentHTML("beforeend", `<div class="result failed"><span class="url error">${escapeHtml(file.name)}：${escapeHtml(error.message)}</span></div>`);
    return false;
  }
}

async function uploadOne(file, done, total) {
  setStatus(`正在处理 ${file.name}（${done + 1}/${total}）……`);
  const isVideo = file.type === "video/mp4";
  if (isVideo) return uploadDirect(file, done, total); // 视频绕过函数 6MB 请求体限制，直传 GitHub
  const payload = await compressForUpload(file);
  if (payload !== file) setStatus(`已压缩 ${file.name}（${(file.size / 1048576).toFixed(1)} MB → ${(payload.size / 1048576).toFixed(1)} MB），上传中……`);
  if (payload.size > 3.5 * 1048576) return uploadDirect(payload, done, total); // 压缩后仍超 3.5MB（或保留原图），走直传
  const form = new FormData(); form.append("file", payload); form.append("partition", state.currentUploadPartition || "");
  try {
    const thumbBlob = await makeThumbBlob(payload);
    if (thumbBlob && thumbBlob.size < payload.size) form.append("thumb", thumbBlob, "thumb.webp");
  } catch {}
  for (let attempt = 1; attempt <= 4; attempt += 1) {
    try {
      // XHR 以获得真实上传进度（大 GIF 不压缩时尤其需要）
      const data = await new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open("POST", "/api/upload");
        xhr.responseType = "json";
        xhr.upload.onprogress = (event) => { if (event.lengthComputable && payload.size > 512 * 1024) setStatus(`${file.name} 上传中 ${(event.loaded / 1048576).toFixed(1)}/${(event.total / 1048576).toFixed(1)} MB（${done + 1}/${total}）`); };
        xhr.onload = () => (xhr.status >= 200 && xhr.status < 300) ? resolve(xhr.response) : reject(new Error(xhr.response?.message || (xhr.status >= 500 ? `服务器处理失败 (${xhr.status})，文件可能过大或超出平台限制` : `请求失败 (${xhr.status})`)));
        xhr.onerror = () => reject(new Error("网络错误"));
        xhr.send(form);
      });
      if (!appendUploadResult(data)) throw new Error("服务端返回了无效图片地址");
      updateQuotaDisplay(data.daily_remaining, Number($("setting-daily-limit").value) || 100);
      return true;
    } catch (error) {
      // 平台偶发的请求体竞态（503 UPLOAD_RETRY）自动重试
      if (error.message.includes("重试") && attempt < 4) { await new Promise((resolve) => setTimeout(resolve, 500 * attempt)); continue; }
      $("upload-results").insertAdjacentHTML("beforeend", `<div class="result failed"><span class="url error">${escapeHtml(file.name)}：${escapeHtml(error.message)}</span></div>`);
      return false;
    }
  }
}

async function uploadBatch(files) {
  if (!files.length) return { ok: 0, failedFiles: [] };
  
  // 准备文件：视频与超大文件走直传；普通图片进行压缩
  const normalPayloads = [];
  const directFiles = [];

  for (const file of files) {
    const isVideo = file.type === "video/mp4";
    if (isVideo) {
      directFiles.push(file);
    } else {
      const payload = await compressForUpload(file);
      if (payload.size > 3.5 * 1048576) {
        directFiles.push(payload);
      } else {
        normalPayloads.push({ original: file, payload });
      }
    }
  }

  let okCount = 0;
  const failedFiles = [];

  // 直传文件单独逐个上传
  for (let i = 0; i < directFiles.length; i += 1) {
    const f = directFiles[i];
    const res = await uploadDirect(f, i, directFiles.length + normalPayloads.length);
    if (res) okCount += 1;
    else failedFiles.push(f);
  }

  // 普通文件：按总大小不超过 2.5MB、一次最多 3 张打包分批提交（保障函数在 5 秒内完成，消除 524 超时风险）
  const batches = [];
  let currentBatch = [];
  let currentSize = 0;

  for (const item of normalPayloads) {
    if (currentBatch.length >= 3 || (currentSize + item.payload.size > 2.5 * 1048576 && currentBatch.length > 0)) {
      batches.push(currentBatch);
      currentBatch = [];
      currentSize = 0;
    }
    currentBatch.push(item);
    currentSize += item.payload.size;
  }
  if (currentBatch.length > 0) batches.push(currentBatch);

  for (let bIdx = 0; bIdx < batches.length; bIdx += 1) {
    const batch = batches[bIdx];
    setStatus(`正在上传第 ${bIdx + 1}/${batches.length} 批图片（共 ${batch.length} 张）……`);

    for (let attempt = 1; attempt <= 3; attempt += 1) {
      try {
        const form = new FormData();
        form.append("partition", state.currentUploadPartition || "");
        for (const item of batch) {
          form.append("files", item.payload, item.payload.name);
          let thumbPart = new Blob([]);
          try {
            const thumbBlob = await makeThumbBlob(item.payload);
            if (thumbBlob && thumbBlob.size > 0 && thumbBlob.size < item.payload.size) thumbPart = thumbBlob;
          } catch {}
          form.append("thumb", thumbPart, "thumb.webp");
        }

        const data = await new Promise((resolve, reject) => {
          const xhr = new XMLHttpRequest();
          xhr.open("POST", "/api/upload");
          xhr.responseType = "json";
          xhr.upload.onprogress = (event) => {
            if (event.lengthComputable) setStatus(`第 ${bIdx + 1}/${batches.length} 批上传中 ${(event.loaded / 1048576).toFixed(1)}/${(event.total / 1048576).toFixed(1)} MB……`);
          };
          xhr.onload = () => (xhr.status >= 200 && xhr.status < 300) ? resolve(xhr.response) : reject(new Error(xhr.response?.message || (xhr.status >= 500 ? `服务器处理失败 (${xhr.status})，文件可能过大或超出平台限制` : `请求失败 (${xhr.status})`)));
          xhr.onerror = () => reject(new Error("网络错误"));
          xhr.send(form);
        });

        const items = Array.isArray(data.items) ? data.items : [data];
        let batchSuccess = 0;
        for (const resItem of items) {
          if (appendUploadResult(resItem)) batchSuccess += 1;
        }
        okCount += batchSuccess;
        if (items.length > 0 && items[0].daily_remaining !== undefined) {
          updateQuotaDisplay(items[0].daily_remaining, Number($("setting-daily-limit").value) || 100);
        }
        break;
      } catch (error) {
        if ((error.message.includes("重试") || error.message.includes("503") || error.message.includes("524") || error.message.includes("502")) && attempt < 3) {
          setStatus(`第 ${bIdx + 1}/${batches.length} 批服务器繁忙，正在自动重试（第 ${attempt} 次）……`);
          await new Promise((resolve) => setTimeout(resolve, 1000 * attempt));
          continue;
        }
        for (const item of batch) {
          failedFiles.push(item.original);
          $("upload-results").insertAdjacentHTML("beforeend", `<div class="result failed"><span class="url error">${escapeHtml(item.original.name)}：${escapeHtml(error.message)}</span></div>`);
        }
        break;
      }
    }
  }

  return { ok: okCount, failedFiles };
}

async function upload(files) {
  const list = [...files];
  if (!list.length || state.uploading) return;
  const partitionChoice = uploadPartition();
  if (partitionChoice && (!/^[\w\u4e00-\u9fff][\w\u4e00-\u9fff-]{0,31}$/u.test(partitionChoice) || /^\d{4}$/.test(partitionChoice))) { showToast("分区名限 1–32 位，支持中文、字母、数字、连字符", true); return; }
  state.currentUploadPartition = partitionChoice;
  setStatus("");
  $("upload-results").innerHTML = "";
  const progress = $("upload-progress"); const bar = $("upload-progress-bar");
  progress.classList.remove("hidden");
  progress.setAttribute("aria-valuenow", "0");
  state.uploading = true;
  $("dropzone").classList.add("uploading");

  try {
    const { ok, failedFiles } = await uploadBatch(list);
    bar.style.width = "100%";
    progress.setAttribute("aria-valuenow", "100");
    state.uploadPartitionChoice = state.currentUploadPartition || "";
    setStatus(ok === list.length ? `全部完成（${ok} 张）` : `完成 ${ok} 张，失败 ${failedFiles.length} 张`, ok !== list.length);
    
    // 更新底部工具栏：如果有失败的文件，添加“重新上传失败图片”按钮
    const footer = $("results-footer");
    footer.classList.remove("hidden");
    let retryBtn = $("results-retry");
    if (failedFiles.length > 0) {
      if (!retryBtn) {
        retryBtn = document.createElement("button");
        retryBtn.id = "results-retry";
        retryBtn.type = "button";
        retryBtn.className = "ghost-button small danger";
        retryBtn.style.marginRight = "auto";
        footer.insertBefore(retryBtn, $("results-clear"));
      }
      retryBtn.hidden = false;
      retryBtn.textContent = `重新上传失败项 (${failedFiles.length})`;
      retryBtn.onclick = () => {
        retryBtn.hidden = true;
        upload(failedFiles);
      };
    } else if (retryBtn) {
      retryBtn.hidden = true;
    }
    if (!ok && failedFiles.length === 0) footer.classList.add("hidden");

    if (ok) invalidateGalleryCache();
    if (state.tab === "gallery" && ok) loadGallery();
  } catch (error) { setStatus(`上传异常：${error.message}`, true); }
  finally { progress.classList.add("hidden"); state.uploading = false; $("dropzone").classList.remove("uploading"); }
}
$("results-clear").onclick = () => {
  $("upload-results").innerHTML = "";
  $("results-footer").classList.add("hidden");
  const retryBtn = $("results-retry");
  if (retryBtn) retryBtn.hidden = true;
  setStatus("");
};
// 恢复上次每页设置（旧值可能是 3 的倍数，吸附到 4 的倍数）
try {
  const saved = Number(localStorage.getItem("image-bed.per-page"));
  if (saved >= 3) {
    const snapped = Math.min(120, Math.max(4, Math.round(saved / 4) * 4));
    $("per-page-input").value = snapped;
    localStorage.setItem("image-bed.per-page", String(snapped));
  }
} catch {}

/* ---------- 图片库（含批量管理） ---------- */
const selection = new Set();
const selectMode = () => state.selectMode === true;

function setSelectMode(on) {
  state.selectMode = on;
  if (!on) { selection.clear(); }
  for (const id of ["select-mode", "select-exit"]) $(id).classList.toggle("hidden", on !== (id === "select-exit"));
  for (const id of ["select-all", "delete-selected"]) $(id).classList.toggle("hidden", !on);
  updateSelectionUi();
  if (state.pageItems) renderGallery(state.pageItems);
}

function updateSelectionUi() {
  $("delete-selected").textContent = `删除选中${selection.size ? `（${selection.size}）` : ""}`;
  $("delete-selected").disabled = selection.size === 0;
  $("select-all").textContent = selection.size && selection.size === (state.pageItems || []).length ? "取消全选" : "全选";
}

function sortItems(items) {
  const list = [...items];
  const mode = dropdownValue($("gallery-sort")) || "newest";
  if (mode === "name") list.sort((a, b) => a.path.localeCompare(b.path, "zh-CN"));
  else if (mode === "oldest") list.reverse();
  return list; // newest 即接口默认顺序（新图在前）
}

function renderGallery(items) {
  state.pageItems = sortItems(items);
  const ordered = state.pageItems;
  // JS 分列瀑布流：按顺序放入当前最矮的列，保证视觉顺序从左到右
  const columnCount = window.matchMedia("(max-width: 560px)").matches ? 1 : window.matchMedia("(max-width: 860px)").matches ? 2 : 4;
  const columns = Array.from({ length: columnCount }, () => []);
  const heights = new Array(columnCount).fill(0);
  for (const item of ordered) {
    const target = heights.indexOf(Math.min(...heights));
    columns[target].push(item);
    heights[target] += 1; // 无固定比例，用张数近似均衡
  }
  const iconButtons = (item) => {
    const safeUrl = safeRemoteUrl(item.url);
    return `<button class="icon-button" data-view="${escapeHtml(safeUrl)}" data-view-path="${escapeHtml(item.path)}" title="查看大图" aria-label="查看大图"><svg width="15" height="15" viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="M2.5 7V4.5A2 2 0 0 1 4.5 2.5H7M13 2.5h2.5a2 2 0 0 1 2 2V7M17.5 13v2.5a2 2 0 0 1-2 2H13M7 17.5H4.5a2 2 0 0 1-2-2V13" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg></button>
    <button class="icon-button" data-copy="${escapeHtml(safeUrl)}" data-copy-path="${escapeHtml(item.path)}" title="复制链接" aria-label="复制链接"><svg width="15" height="15" viewBox="0 0 20 20" fill="none" aria-hidden="true"><path d="M8.5 12.5a3.5 3.5 0 0 0 5 0l3-3a3.5 3.5 0 1 0-5-5l-1.5 1.5M11.5 7.5a3.5 3.5 0 0 0-5 0l-3 3a3.5 3.5 0 1 0 5 5l1.5-1.5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg></button>
    <button class="icon-button" data-copy="${escapeHtml(`![image](${safeUrl})`)}" data-copy-path="${escapeHtml(item.path)}" title="复制 Markdown" aria-label="复制 Markdown"><svg width="15" height="15" viewBox="0 0 20 20" fill="none" aria-hidden="true"><rect x="1.5" y="4.5" width="17" height="11" rx="1.5" stroke="currentColor" stroke-width="1.5"/><path d="M4.5 12.5v-5l2.5 3 2.5-3v5M13 7.5v5M13 12.5l-1.8-1.8M13 12.5l1.8-1.8" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg></button>`;
  };
  const card = (item) => {
    const safeUrl = safeRemoteUrl(item.url);
    const alt = escapeHtml(item.path || "图片");
    const sizeLabel = Number.isFinite(item.bytes) ? `原图 ${(item.bytes / 1048576).toFixed(1)} MB` : "原图";
    const media = item.type === "video"
      ? `<video muted loop preload="metadata" playsinline ${item.thumb ? `poster="${escapeHtml(safeRemoteUrl(item.thumb))}" ` : ""}src="${escapeHtml(safeUrl)}"></video>`
      : item.thumb
        ? `<img loading="lazy" decoding="async" src="${escapeHtml(safeRemoteUrl(item.thumb))}" alt="${alt}" />`
        // 存量老图没有缩略图，直接挂原图会让一页下载几十 MB，改为按需点击加载
        : `<button type="button" class="thumb-missing" data-load-original="${escapeHtml(safeUrl)}" data-alt="${alt}"><span>无缩略图</span><small>点击加载${escapeHtml(sizeLabel)}</small></button>`;
    return selectMode()
      ? `<figure class="shot selectable${selection.has(item.path) ? " selected" : ""}" data-toggle="${escapeHtml(item.path)}">${media}<span class="check${selection.has(item.path) ? " checked" : ""}" aria-hidden="true"></span></figure>`
      : `<figure class="shot">${media}<figcaption class="shot-overlay">${iconButtons(item)}</figcaption></figure>`;
  };
  $("gallery").innerHTML = columns.map((column) => `<div class="masonry-col">${column.map(card).join("")}</div>`).join("");
  $("gallery").querySelectorAll("[data-view]").forEach((button) => button.onclick = () => openLightbox(button.dataset.view, button.dataset.viewPath));
  $("gallery").querySelectorAll("[data-copy]").forEach((button) => button.onclick = async () => copyText(button.dataset.copy, button, button.dataset.copyPath, button.title === "复制 Markdown" ? "Markdown" : "链接"));
  $("gallery").querySelectorAll("[data-load-original]").forEach((button) => {
    button.onclick = () => {
      const hint = button.querySelector("small");
      button.disabled = true; if (hint) hint.textContent = "正在加载原图…";
      const image = document.createElement("img");
      image.decoding = "async"; image.alt = button.dataset.alt || "图片"; image.src = button.dataset.loadOriginal;
      image.onload = () => button.replaceWith(image);
      image.onerror = () => { button.disabled = false; if (hint) hint.textContent = "加载失败，点击重试"; };
    };
  });
  // 选择模式下点卡片任意位置切换选中
  if (selectMode()) $("gallery").querySelectorAll(".shot.selectable").forEach((node) => node.onclick = () => { const path = node.dataset.toggle; selection.has(path) ? selection.delete(path) : selection.add(path); renderGallery(state.pageItems); updateSelectionUi(); });
  updateSelectionUi();
}
$("gallery-scope") && wireDropdown($("gallery-scope"), (value) => {
  state.galleryScope = value || "mine";
  try { localStorage.setItem("image-bed.gallery-scope", state.galleryScope); } catch {}
  state.page = 1;
  invalidateGalleryCache();
  loadGallery();
});
$("gallery-sort") && wireDropdown($("gallery-sort"), () => renderGallery(state.pageItems || []));
$("gallery-partition") && wireDropdown($("gallery-partition"), (value) => { state.galleryPartition = value || "all"; try { localStorage.setItem("image-bed.gallery-partition", state.galleryPartition); } catch {} state.page = 1; loadGallery(); });
$("upload-partition-dd") && wireDropdown($("upload-partition-dd"), () => syncNewPartitionInput());
$("upload-partition-new").onkeydown = (event) => { if (event.key === "Enter") { event.preventDefault(); commitNewPartition(); } };
$("upload-partition-new").onblur = () => commitNewPartition();
renderDropdown($("gallery-scope"), SCOPE_OPTIONS, state.galleryScope || "mine");
renderDropdown($("gallery-sort"), SORT_OPTIONS, "newest");
updatePartitionUi(); // 启动时完整渲染所有分区控件（上传下拉、筛选、设置列表），不再依赖图片库接口返回
// 每页数量：自定义输入（4 的倍数，4-120，与桌面端 4 列瀑布流对齐），失焦或回车生效
function perPageValue() { const n = Math.round(Number($("per-page-input").value) / 4) * 4; return Math.min(120, Math.max(4, Number.isFinite(n) && n >= 4 ? n : 12)); }
function onPerPageChange() {
  const input = $("per-page-input");
  const snapped = perPageValue();
  input.value = snapped;
  try { localStorage.setItem("image-bed.per-page", String(snapped)); } catch {}
  if (snapped !== state.perPage) { state.perPage = snapped; state.page = 1; invalidateGalleryCache(); loadGallery(); }
}
$("per-page-input").onchange = onPerPageChange;
$("per-page-input").onkeydown = (event) => { if (event.key === "Enter") event.target.blur(); };

function galleryCacheKey(page, perPage) { return `${GALLERY_CACHE_PREFIX}${encodeURIComponent(state.login || "unknown")}.${state.galleryScope || "mine"}.${state.galleryPartition || "all"}.${perPage}.${page}`; }
function partitionQueryParam() {
  const partition = state.galleryPartition || "all";
  const partParam = partition === "all" ? "" : `&partition=${encodeURIComponent(partition)}`;
  const scopeParam = state.isAdmin && state.galleryScope === "all" ? "&scope=all" : "";
  return `${partParam}${scopeParam}`;
}
function renderPartitionConfig() {
  const list = $("partition-config-list");
  if (!list) return;
  const config = state.partitionConfig || {};
  const entries = [["default", "默认图床（无分区）"], ...(state.partitions || []).filter(Boolean).map((name) => [name, name])];
  list.innerHTML = entries.length ? entries.map(([key, label]) => `<label class="partition-row"><span class="partition-name">${escapeHtml(label)}</span><span class="partition-toggle"><input type="checkbox" data-partition="${escapeHtml(key)}" ${config[key]?.compress === false ? "checked" : ""} />保留原图</span></label>`).join("") : '<p class="field-hint">上传图片后，分区会显示在这里，可单独选择是否保留原图。</p>';
}
function updatePartitionUi() {
  const names = (state.partitions || []).filter(Boolean);
  if (names.length) { try { localStorage.setItem("image-bed.partitions", JSON.stringify(names)); } catch {} }
  const gallerySelect = $("gallery-partition");
  if (gallerySelect) renderDropdown(gallerySelect, [["all", "全部分区"], ["default", "默认图床"], ...names.map((name) => [name, name])], state.galleryPartition);
  const uploadDropdown = $("upload-partition-dd");
  if (uploadDropdown) {
    const wanted = state.uploadPartitionChoice || "";
    renderDropdown(uploadDropdown, [["", "默认图床"], ...names.map((name) => [name, name]), ["__new__", "新建分区…"]], ["", ...names, "__new__"].includes(wanted) ? wanted : "");
    syncNewPartitionInput();
  }
  renderPartitionConfig();
}
function syncNewPartitionInput() {
  const dd = $("upload-partition-dd"), input = $("upload-partition-new");
  if (!dd || !input) return;
  const isNew = dropdownValue(dd) === "__new__";
  dd.classList.toggle("hidden", isNew); // 新建模式下隐藏下拉，其余时候显示
  input.classList.toggle("hidden", !isNew); // 仅新建模式显示输入框
  if (isNew) { input.value = ""; input.focus(); }
}
function commitNewPartition() {
  const input = $("upload-partition-new");
  if (!input || input.classList.contains("hidden")) return;
  const name = input.value.trim();
  if (name && (!/^[\w\u4e00-\u9fff][\w\u4e00-\u9fff-]{0,31}$/u.test(name) || /^\d{4}$/.test(name))) { showToast("分区名限 1–32 位，支持中文、字母、数字、连字符", true); input.focus(); return; }
  if (name && !(state.partitions || []).includes(name)) state.partitions = [...(state.partitions || []), name];
  state.uploadPartitionChoice = name;
  updatePartitionUi();
}
function uploadPartition() {
  const value = dropdownValue($("upload-partition-dd"));
  return value === "__new__" ? ($("upload-partition-new")?.value || "").trim() : value;
}
function readGalleryCache(page, perPage) {
  try { const entry = JSON.parse(localStorage.getItem(galleryCacheKey(page, perPage)) || "null"); return entry && Array.isArray(entry.items) && Date.now() - entry.savedAt < GALLERY_CACHE_TTL ? entry : null; } catch { return null; }
}
function pruneGalleryCache() {
  try {
    const entries = Object.keys(localStorage).filter((key) => key.startsWith(GALLERY_CACHE_PREFIX)).map((key) => { try { return { key, savedAt: JSON.parse(localStorage.getItem(key)).savedAt || 0 }; } catch { return { key, savedAt: 0 }; } }).sort((a, b) => b.savedAt - a.savedAt);
    entries.forEach((entry, index) => { if (index >= GALLERY_CACHE_LIMIT || Date.now() - entry.savedAt >= GALLERY_CACHE_TTL) localStorage.removeItem(entry.key); });
  } catch {}
}
function writeGalleryCache(page, perPage, items, hasNext, total) { try { localStorage.setItem(galleryCacheKey(page, perPage), JSON.stringify({ savedAt: Date.now(), items, hasNext, total: Number.isFinite(total) ? total : null })); pruneGalleryCache(); } catch {} }
function totalPagesFor(perPage) { return state.totalItems ? Math.max(1, Math.ceil(state.totalItems / perPage)) : null; }
function renderPager(perPage) {
  const totalPages = totalPagesFor(perPage);
  $("page-label").textContent = totalPages ? `第 ${state.page} / ${totalPages} 页` : `第 ${state.page} 页`;
  const jump = $("page-jump-input");
  if (!jump) return;
  jump.max = totalPages ? String(totalPages) : "";
  if (document.activeElement !== jump) jump.value = "";
}

function onPageJump() {
  const input = $("page-jump-input");
  const target = Math.floor(Number(input.value));
  input.value = "";
  if (!Number.isSafeInteger(target) || target < 1) return;
  const totalPages = totalPagesFor(perPageValue());
  // 总页数还不知道时不跳：跳到越界的页会触发逐页回退，等于自己给自己刷一堆请求
  if (!totalPages) { showToast("正在统计总页数，稍后再跳页"); return; }
  const page = Math.min(target, totalPages);
  if (page !== target) showToast(`一共 ${totalPages} 页，已跳到最后一页`);
  if (page === state.page) { renderPager(perPageValue()); return; }
  state.page = page;
  loadGallery();
}
function invalidateGalleryCache() { try { Object.keys(localStorage).filter((key) => key.startsWith(GALLERY_CACHE_PREFIX) || key.startsWith("image-bed.gallery-page1.")).forEach((key) => localStorage.removeItem(key)); } catch {} galleryPrefetches.clear(); }
async function prefetchGallery(page, perPage) {
  const key = galleryCacheKey(page, perPage); if (readGalleryCache(page, perPage) || galleryPrefetches.has(key)) return;
  const task = api(`/api/history?page=${page}&per_page=${perPage}${partitionQueryParam()}`).then((data) => { writeGalleryCache(page, perPage, data.items, data.has_next, data.total); warmThumbs(data.items); }).catch(() => {}).finally(() => galleryPrefetches.delete(key));
  galleryPrefetches.set(key, task); await task;
}
// 邻页缩略图一并预热：边缘首次未命中一张要 1.5 秒上下，先把字节拉进浏览器缓存，翻页时图片就是热的
function warmThumbs(items) {
  if (document.hidden) return;
  const urls = (items || []).map((item) => safeRemoteUrl(item.thumb)).filter(Boolean).slice(0, WARM_THUMB_LIMIT);
  if (!urls.length) return;
  const schedule = window.requestIdleCallback || ((callback) => setTimeout(callback, 400));
  schedule(() => urls.forEach((url) => { const image = new Image(); image.decoding = "async"; image.src = url; }));
}

async function loadGallery(options = {}) {
  const requestId = ++state.galleryRequest;
  const perPage = perPageValue();
  const fresh = !!options.fresh;
  $("gallery-login").classList.add("hidden");
  $("gallery-empty").classList.add("hidden");
  $("select-mode").classList.add("hidden");
  const cached = fresh ? null : readGalleryCache(state.page, perPage);
  if (cached) {
    applyGalleryPage(cached.items, cached.hasNext, cached.total, perPage);
    if (Date.now() - cached.savedAt < GALLERY_FRESH_MS) { prefetchNeighbours(perPage); return; }
  }
  else $("gallery").innerHTML = '<div class="skeleton" style="height:220px"></div><div class="skeleton" style="height:160px"></div><div class="skeleton" style="height:200px"></div>';
  try {
    const data = await api(`/api/history?page=${state.page}&per_page=${perPage}${partitionQueryParam()}${fresh ? "&fresh=1" : ""}`);
    if (requestId !== state.galleryRequest) return;
    const items = data.items;
    if (Array.isArray(data.partitions)) { state.partitions = data.partitions; updatePartitionUi(); }
    writeGalleryCache(state.page, perPage, items, data.has_next, data.total);
    applyGalleryPage(items, data.has_next, data.total, perPage, { rerender: !cached || !sameGalleryItems(cached.items, items) });
    if (!items.length && state.page > 1) { state.page -= 1; loadGallery(); return; }
    if (!items.length) { $("gallery").innerHTML = ""; $("gallery-empty").classList.remove("hidden"); }
    prefetchNeighbours(perPage);
  } catch (error) {
    if (requestId !== state.galleryRequest) return;
    if (cached) { setStatusQuiet(); return; }
    if (error.code === "UNAUTHENTICATED") { notifySessionExpired(); $("gallery").innerHTML = ""; $("gallery-login").classList.remove("hidden"); }
    else $("gallery").innerHTML = `<p class="status error">${escapeHtml(error.message)}</p>`;
  }
}
function applyGalleryPage(items, hasNext, total, perPage, { rerender = true } = {}) {
  state.hasNext = hasNext;
  state.totalItems = Number.isFinite(total) ? total : null;
  if (rerender) renderGallery(items);
  $("previous").disabled = state.page === 1;
  $("next").disabled = !hasNext;
  renderPager(perPage);
  $("gallery-count").textContent = state.totalItems ? `共 ${state.totalItems} 张` : `本页 ${items.length} 张`;
  $("select-mode").classList.toggle("hidden", !items.length);
}
// 整块 innerHTML 替换会让这一页的图片全部重新解码，看起来像又加载了一遍，所以内容没变就别重绘
function sameGalleryItems(before, after) {
  return before.length === after.length && after.every((item, index) => item.path === before[index].path && item.thumb === before[index].thumb && item.url === before[index].url);
}
function prefetchNeighbours(perPage) {
  const schedule = window.requestIdleCallback || ((callback) => setTimeout(callback, 150));
  for (const page of [state.page + 1, state.page - 1]) {
    if (page < 1 || (page > state.page && !state.hasNext)) continue;
    schedule(() => prefetchGallery(page, perPage));
  }
}
function setStatusQuiet() { $("gallery-count").textContent = `共 ${state.totalItems ?? (state.pageItems || []).length} 张（缓存）`; }

async function deleteSelected() {
  const paths = [...selection];
  if (!paths.length) return;
  if (!await confirmAsync(`确定删除选中的 ${paths.length} 张图片？删除后链接立即失效。`)) return;
  
  // 1. 前端乐观更新：立即清空选择并从当前页移除卡片，不提前请求 /api/history
  const removedSet = new Set(paths);
  selection.clear();
  $("delete-selected").disabled = true;
  showToast(`正在后台删除 ${paths.length} 张图片……`);
  if (Array.isArray(state.pageItems)) {
    const nextItems = state.pageItems.filter((item) => !removedSet.has(item.path));
    applyGalleryPage(nextItems, state.hasNext, Math.max(0, (state.totalItems || nextItems.length) - paths.length), perPageValue(), { rerender: true });
  }
  invalidateGalleryCache();

  // 2. 后台异步批量删除（由后端一次性 commit 删掉）
  try {
    const data = await api("/api/delete", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ paths })
    });
    if (data.ok) {
      showToast(`成功删除 ${paths.length} 张图片`);
    } else {
      showToast(`删除部分失败：${(data.failed || []).map(f => f.message).join(", ")}`, true);
    }
  } catch (error) {
    showToast(`删除失败：${error.message}`, true);
  } finally {
    $("delete-selected").disabled = false;
    invalidateGalleryCache();
    await loadGallery({ fresh: true });
  }
}

/* ---------- 大图查看 ---------- */
async function getGalleryPage(page, perPage) {
  const cached = readGalleryCache(page, perPage);
  if (cached) return { items: cached.items, has_next: cached.hasNext, cached: true };
  const key = galleryCacheKey(page, perPage);
  if (galleryPrefetches.has(key)) return galleryPrefetches.get(key);
  const task = api(`/api/history?page=${page}&per_page=${perPage}${partitionQueryParam()}`).then((data) => { writeGalleryCache(page, perPage, data.items, data.has_next, data.total); return data; }).finally(() => galleryPrefetches.delete(key));
  galleryPrefetches.set(key, task); return task;
}
async function navigateLightbox(direction) {
  if (state.lightboxLoading) return;
  const items = state.lightboxItems || [];
  if (direction > 0 && state.lightboxIndex < items.length - 1) { state.lightboxIndex += 1; updateLightbox(); return; }
  if (direction < 0 && state.lightboxIndex > 0) { state.lightboxIndex -= 1; updateLightbox(); return; }
  const page = state.lightboxPage + direction; if (page < 1 || (direction > 0 && !state.lightboxHasNext)) return;
  state.lightboxLoading = true; updateLightboxControls();
  try { const data = await getGalleryPage(page, state.lightboxPerPage); if (!data.items.length) throw new Error("没有更多图片"); state.lightboxPage = page; state.lightboxItems = data.items; state.lightboxHasNext = data.has_next; state.lightboxIndex = direction > 0 ? 0 : data.items.length - 1; updateLightbox(); } catch { showToast("加载更多图片失败"); } finally { state.lightboxLoading = false; updateLightboxControls(); }
}
function updateLightboxControls() { $("lightbox-prev").disabled = state.lightboxLoading || (state.lightboxIndex <= 0 && state.lightboxPage <= 1); $("lightbox-next").disabled = state.lightboxLoading || (state.lightboxIndex >= (state.lightboxItems || []).length - 1 && !state.lightboxHasNext); }

function openLightbox(url, path) {
  const items = state.pageItems || [], index = items.findIndex((item) => item.path === path || item.url === url);
  if (index < 0) { showToast("图片不在当前页面"); return; }
  state.lightboxItems = items; state.lightboxPage = state.page; state.lightboxPerPage = perPageValue(); state.lightboxHasNext = state.hasNext; state.lightboxIndex = index; state.lightboxOpener = document.activeElement; updateLightbox(); $("lightbox").classList.remove("hidden"); $("lightbox").setAttribute("aria-hidden", "false"); $("lightbox-close").focus();
}
let hoverWarmTimer = 0;
$("gallery").addEventListener("pointerover", (event) => {
  const shot = event.target.closest(".shot[data-url]");
  if (!shot || shot.dataset.type === "video") return;
  clearTimeout(hoverWarmTimer);
  hoverWarmTimer = setTimeout(() => warmOriginalImage(shot.dataset.url), 150);
});
$("gallery").addEventListener("pointerout", (event) => {
  if (event.target.closest(".shot[data-url]")) clearTimeout(hoverWarmTimer);
});

function updateLightbox() {
  const item = (state.lightboxItems || [])[state.lightboxIndex]; if (!item) return; const url = item.url, path = item.path;
  const image = $("lightbox-image"), videoEl = $("lightbox-video"), status = $("lightbox-status"), token = (state.lightboxImageToken = (state.lightboxImageToken || 0) + 1);
  const isVideo = item.type === "video";
  image.onload = null; image.onerror = null;
  image.src = ""; image.hidden = true;
  videoEl.pause?.(); videoEl.removeAttribute("src"); videoEl.hidden = true;
  status.hidden = false; status.textContent = state.lightboxLoading ? "正在加载更多图片…" : isVideo ? "视频加载中…" : "原图加载中…";
  if (isVideo) {
    videoEl.onloadeddata = () => { if (token === state.lightboxImageToken) status.hidden = true; };
    videoEl.onerror = () => { if (token === state.lightboxImageToken) { status.hidden = false; status.textContent = "视频加载失败，请稍后重试"; } };
    videoEl.src = url;
  } else {
    const thumbUrl = safeRemoteUrl(item.thumb);
    if (thumbUrl) {
      image.src = thumbUrl;
      image.hidden = false;
    }
    const hiRes = new Image();
    hiRes.decoding = "async";
    hiRes.onload = () => {
      if (token !== state.lightboxImageToken) return;
      warmedOriginals.add(url);
      image.src = url;
      image.hidden = false;
      status.hidden = true;
    };
    hiRes.onerror = () => {
      if (token !== state.lightboxImageToken) return;
      if (!thumbUrl) { status.hidden = false; status.textContent = "图片加载失败，请稍后重试"; }
      else { status.hidden = false; status.textContent = "原图加载失败，当前显示缩略图"; }
    };
    hiRes.src = url;
    // 静默预加载前后两张原图
    for (const offset of [-1, 1]) {
      const neighbor = (state.lightboxItems || [])[state.lightboxIndex + offset];
      if (neighbor && neighbor.type !== "video") warmOriginalImage(neighbor.url);
    }
  }
  image.alt = path || "预览图片"; $("lightbox-url").textContent = url; $("lightbox-index").textContent = `${state.lightboxPage} 页 · ${state.lightboxIndex + 1} / ${state.lightboxItems.length}`; updateLightboxControls(); $("lightbox-copy").onclick = async () => copyText(url, $("lightbox-copy"), path); $("lightbox-copy-md").onclick = async () => copyText(`![image](${url})`, $("lightbox-copy-md"), path); $("lightbox-open").href = url; $("lightbox-delete").style.display = state.loggedIn ? "" : "none"; $("lightbox-delete").onclick = () => deleteImage(url, path);
}
async function deleteImage(url, knownPath) {
  if (!await confirmAsync("确定删除这张图片？删除后链接立即失效。")) return;
  $("lightbox-delete").disabled = true; $("lightbox-delete").textContent = "删除中……";
  try {
    if (!knownPath) throw new Error("缺少图片仓库路径，无法删除");
    const data = await api("/api/delete", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ paths: [knownPath] }) });
    const targetPath = knownPath;
    if (!(data.deleted || []).includes(targetPath) || (data.failed || []).some((item) => item.path === targetPath)) throw new Error(data.failed?.find((item) => item.path === targetPath)?.message || "图片删除未完成");
    invalidateGalleryCache(); closeLightbox(); loadGallery({ fresh: true });
  } catch (error) { showToast(`删除失败：${error.message}`, true); }
  finally { $("lightbox-delete").disabled = false; $("lightbox-delete").textContent = "删除"; }
}
function closeLightbox() { $("lightbox-image").src = ""; const videoEl = $("lightbox-video"); videoEl.pause?.(); videoEl.removeAttribute("src"); $("lightbox").classList.add("hidden"); $("lightbox").setAttribute("aria-hidden", "true"); state.lightboxOpener?.focus?.(); state.lightboxOpener = null; }
$("lightbox-close").onclick = closeLightbox;
$("lightbox-prev").onclick = () => navigateLightbox(-1);
$("lightbox-next").onclick = () => navigateLightbox(1);
document.addEventListener("keydown", (event) => { if (event.key !== "Tab" || $("lightbox").classList.contains("hidden")) return; trapFocus($("lightbox"), event); });
document.addEventListener("keydown", (event) => { if (!$("lightbox").classList.contains("hidden")) { if (event.key === "ArrowLeft") { event.preventDefault(); navigateLightbox(-1); } if (event.key === "ArrowRight") { event.preventDefault(); navigateLightbox(1); } } if (event.key === "Escape") { if (!$("lightbox").classList.contains("hidden")) closeLightbox(); if (!$("settings-panel").classList.contains("hidden")) { $("settings-panel").classList.add("hidden"); $("account-toggle")?.setAttribute("aria-expanded", "false"); $("account-toggle")?.focus(); } } });

/* ---------- 标签页 ---------- */
function switchTab(tab, moveFocus = false) {
  state.tab = tab;
  const tabs = [...document.querySelectorAll(".nav-link")];
  for (const node of tabs) {
    const selected = node.dataset.tab === tab;
    node.classList.toggle("active", selected); node.setAttribute("aria-selected", String(selected)); node.setAttribute("tabindex", selected ? "0" : "-1");
  }
  if (moveFocus) tabs.find((node) => node.dataset.tab === tab)?.focus();
  $("page-home").classList.toggle("hidden", tab !== "home"); $("page-gallery").classList.toggle("hidden", tab !== "gallery"); $("page-stats").classList.toggle("hidden", tab !== "stats");
  history.replaceState(null, "", tab === "home" ? "/" : tab === "gallery" ? "/#gallery" : "/#stats");
  if (tab === "home") updatePartitionUi();
  if (tab === "gallery") { if (state.loggedIn) loadGallery(); else { $("gallery").innerHTML = ""; $("gallery-login").classList.remove("hidden"); } }
  if (tab === "stats") { if (state.loggedIn && state.isAdmin) loadStorageStats(); else { $("storage-stats-content").innerHTML = '<p class="stats-login-hint">仅管理员可查看存储统计。<a class="primary-button" href="/api/auth/login">使用 GitHub 登录</a></p>'; } }
}
for (const node of document.querySelectorAll(".nav-link")) {
  node.onclick = () => switchTab(node.dataset.tab);
  node.onkeydown = (event) => {
    const tabs = [...document.querySelectorAll(".nav-link")], index = tabs.indexOf(node);
    let next = index;
    if (event.key === "ArrowRight" || event.key === "ArrowDown") next = (index + 1) % tabs.length;
    else if (event.key === "ArrowLeft" || event.key === "ArrowUp") next = (index - 1 + tabs.length) % tabs.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = tabs.length - 1;
    else return;
    event.preventDefault(); switchTab(tabs[next].dataset.tab, true);
  };
}
$("empty-go").onclick = () => switchTab("home");
$("select-mode").onclick = () => setSelectMode(true);
$("select-exit").onclick = () => setSelectMode(false);
$("select-all").onclick = () => { const items = state.pageItems || []; const all = items.length && items.every((item) => selection.has(item.path)); if (all) items.forEach((item) => selection.delete(item.path)); else items.forEach((item) => selection.add(item.path)); renderGallery(items); updateSelectionUi(); };
$("delete-selected").onclick = deleteSelected;

/* ---------- 事件绑定 ---------- */
$("file-input").onchange = (event) => { const files = [...event.target.files]; event.target.value = ""; if (files.length) upload(files); };
// 剪贴板粘贴上传：任何位置 Ctrl/Cmd+V 粘贴截图或复制的图片
document.addEventListener("paste", (event) => {
  const files = [...(event.clipboardData?.items || [])].filter((item) => item.type.startsWith("image/")).map((item) => item.getAsFile()).filter(Boolean);
  if (!files.length) return;
  if (!state.loggedIn) { event.preventDefault(); showToast("请先使用 GitHub 登录，再粘贴上传图片", true); return; }
  event.preventDefault();
  switchTab("home");
  const named = files.map((file, index) => new File([file], file.name || `剪贴板图片-${Date.now()}-${index + 1}.png`, { type: file.type }));
  upload(named);
});
$("dropzone").ondragover = (event) => { event.preventDefault(); $("dropzone").classList.add("dragging"); };
$("dropzone").ondragleave = () => $("dropzone").classList.remove("dragging");
$("dropzone").ondrop = (event) => { event.preventDefault(); $("dropzone").classList.remove("dragging"); if (event.dataTransfer.files.length) upload(event.dataTransfer.files); };
$("setting-save").onclick = saveSettings;
$("thumb-scan").onclick = checkThumbnails;
$("setting-add-user").onclick = addUserToAllowlist;
$("setting-new-user").onkeydown = (event) => { if (event.key === "Enter") { event.preventDefault(); addUserToAllowlist(); } };
$("setting-hero-blur").oninput = (event) => { const value = Number(event.target.value); $("hero-blur-value").textContent = value; applyHeroBlur(value); };
$("hero-remove").onclick = async () => { $("setting-hero-url").value = ""; await saveSettings(); };
document.addEventListener("click", (event) => { if (!$("settings-panel").contains(event.target) && !$("account-toggle")?.contains(event.target)) { $("settings-panel").classList.add("hidden"); $("account-toggle")?.setAttribute("aria-expanded", "false"); } });
$("previous").onclick = () => { state.page -= 1; loadGallery(); };
$("next").onclick = () => { state.page += 1; loadGallery(); };
$("page-jump-input").onchange = onPageJump;
$("page-jump-input").onkeydown = (event) => { if (event.key === "Enter") { event.preventDefault(); onPageJump(); } };

handleAuthResult();
loadAccount();
initThemeToggle();
try { const savedPartition = localStorage.getItem("image-bed.gallery-partition"); if (savedPartition) { state.galleryPartition = savedPartition; renderDropdown($("gallery-partition"), [["all", "全部分区"], ["default", "默认图床"]], state.galleryPartition); } } catch {}
try { const savedPartitions = JSON.parse(localStorage.getItem("image-bed.partitions") || "null"); if (Array.isArray(savedPartitions)) state.partitions = savedPartitions; } catch {}
// 初始进入：switchTab 会按登录态分流图片库；但 loadAccount 尚未返回，
// 先假设未登录显示引导卡片，loadAccount 确认登录后（若停在图片库）再真正加载
switchTab(location.hash === "#gallery" ? "gallery" : "home");
