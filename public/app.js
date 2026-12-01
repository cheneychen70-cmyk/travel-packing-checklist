(() => {
  const LS_ACTOR_KEY = 'travel_checklist_actor_id_v1';
  const LS_VIEW_KEY = 'travel_checklist_view_scope_v1';
  const LS_CACHE_KEY = 'travel_checklist_state_cache_v1';

  const STATUS_LIST = ['未準備', '已準備', '隨身攜帶', '免帶/已確認'];

  let appState = null;
  let isStaticMode = false;
  let activeActorId = localStorage.getItem(LS_ACTOR_KEY) || '';
  let viewScope = localStorage.getItem(LS_VIEW_KEY) || ''; // 'all' or memberId
  let statusFilter = 'all'; // 'all' | 'unready' | 'ready' | 'personal' | 'shared'
  let categoryFilter = 'all';
  let searchQuery = '';
  let eventSource = null;
  let toastTimer = null;

  // DOM Elements
  const syncBadge = document.getElementById('syncBadge');
  const syncText = document.getElementById('syncText');
  const activeActorDot = document.getElementById('activeActorDot');
  const activeActorLabel = document.getElementById('activeActorLabel');
  const openMemberModalBtn = document.getElementById('openMemberModalBtn');

  const progressScopeTitle = document.getElementById('progressScopeTitle');
  const progressFraction = document.getElementById('progressFraction');
  const progressPercent = document.getElementById('progressPercent');
  const mainProgressBar = document.getElementById('mainProgressBar');
  const segPacked = document.getElementById('segPacked');
  const segCarry = document.getElementById('segCarry');
  const segExempt = document.getElementById('segExempt');
  const cntPacked = document.getElementById('cntPacked');
  const cntCarry = document.getElementById('cntCarry');
  const cntExempt = document.getElementById('cntExempt');
  const cntUnready = document.getElementById('cntUnready');
  const memberTabs = document.getElementById('memberTabs');

  const overviewToggleBtn = document.getElementById('overviewToggleBtn');
  const overviewBody = document.getElementById('overviewBody');
  const overviewChevron = document.getElementById('overviewChevron');
  const tripSubtitle = document.getElementById('tripSubtitle');
  const categoryStatsGrid = document.getElementById('categoryStatsGrid');
  const tipsList = document.getElementById('tipsList');

  const searchInput = document.getElementById('searchInput');
  const clearSearchBtn = document.getElementById('clearSearchBtn');
  const statusFilterRow = document.getElementById('statusFilterRow');
  const categoryPillsRow = document.getElementById('categoryPillsRow');
  const checklistContainer = document.getElementById('checklistContainer');

  const identityModal = document.getElementById('identityModal');
  const identityChoiceList = document.getElementById('identityChoiceList');
  const membersModal = document.getElementById('membersModal');
  const membersForm = document.getElementById('membersForm');
  const membersEditorList = document.getElementById('membersEditorList');
  const addItemModal = document.getElementById('addItemModal');
  const addItemForm = document.getElementById('addItemForm');
  const activityModal = document.getElementById('activityModal');
  const activityList = document.getElementById('activityList');
  const toastEl = document.getElementById('toast');

  function showToast(msg) {
    toastEl.textContent = msg;
    toastEl.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastEl.hidden = true;
    }, 2600);
  }

  function setSyncStatus(mode, text) {
    syncBadge.className = `sync-badge ${mode}`;
    syncText.textContent = text;
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function formatShortTime(iso) {
    if (!iso) return '';
    try {
      const d = new Date(iso);
      const mm = String(d.getMonth() + 1).padStart(2, '0');
      const dd = String(d.getDate()).padStart(2, '0');
      const hh = String(d.getHours()).padStart(2, '0');
      const mi = String(d.getMinutes()).padStart(2, '0');
      return `${mm}/${dd} ${hh}:${mi}`;
    } catch {
      return '';
    }
  }

  function createInitialStateFromSeed(seed) {
    const defaultMembers = [
      { id: 'm1', name: '旅伴 A', isDriver: true, color: '#1E4D3B' },
      { id: 'm2', name: '旅伴 B', isDriver: false, color: '#0369A1' },
    ];
    const items = (seed.items || []).map((item) => {
      const statusByMember = {};
      if (item.ownerType === '各自') {
        for (const m of defaultMembers) {
          statusByMember[m.id] = {
            status: item.defaultStatus || '未準備',
            updatedAt: null,
            updatedBy: null,
          };
        }
      }
      return {
        ...item,
        isCustom: false,
        memo: '',
        statusByMember,
        sharedStatus: {
          status: item.defaultStatus || '未準備',
          updatedAt: null,
          updatedBy: null,
        },
      };
    });

    return {
      version: 1,
      title: seed.title,
      subtitle: seed.subtitle,
      statuses: STATUS_LIST,
      tips: seed.tips || [],
      members: defaultMembers,
      items,
      updatedAt: new Date().toISOString(),
      activityLog: [],
    };
  }

  function pushLocalActivity(entry) {
    if (!appState) return;
    if (!Array.isArray(appState.activityLog)) appState.activityLog = [];
    appState.activityLog.unshift({
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      at: new Date().toISOString(),
      ...entry,
    });
    if (appState.activityLog.length > 80) {
      appState.activityLog.length = 80;
    }
  }

  function getActiveMember() {
    if (!appState || !appState.members.length) return null;
    return appState.members.find((m) => m.id === activeActorId) || appState.members[0];
  }

  function isReadyStatus(status) {
    return status && status !== '未準備';
  }

  function getItemStatusForMember(item, memberId) {
    if (item.ownerType === '各自') {
      return item.statusByMember?.[memberId]?.status || '未準備';
    }
    return item.sharedStatus?.status || '未準備';
  }

  function computeStatsForScope(scope) {
    const counts = {
      '已準備': 0,
      '隨身攜帶': 0,
      '免帶/已確認': 0,
      '未準備': 0,
      total: 0,
      done: 0,
      percent: 0,
    };
    if (!appState) return counts;

    if (scope === 'all') {
      for (const item of appState.items) {
        if (item.ownerType === '各自') {
          for (const m of appState.members) {
            const st = getItemStatusForMember(item, m.id);
            counts[st] = (counts[st] || 0) + 1;
            counts.total += 1;
            if (isReadyStatus(st)) counts.done += 1;
          }
        } else {
          const st = item.sharedStatus?.status || '未準備';
          counts[st] = (counts[st] || 0) + 1;
          counts.total += 1;
          if (isReadyStatus(st)) counts.done += 1;
        }
      }
    } else {
      const member = appState.members.find((m) => m.id === scope);
      const isDriver = member ? member.isDriver : false;
      for (const item of appState.items) {
        if (item.ownerType === '駕駛' && !isDriver) continue;
        const st = getItemStatusForMember(item, scope);
        counts[st] = (counts[st] || 0) + 1;
        counts.total += 1;
        if (isReadyStatus(st)) counts.done += 1;
      }
    }

    counts.percent = counts.total ? Math.round((counts.done / counts.total) * 100) : 0;
    return counts;
  }

  function renderHeaderAndProgress() {
    if (!appState) return;
    const actor = getActiveMember();
    if (actor) {
      activeActorDot.style.background = actor.color || '#A7F3D0';
      activeActorLabel.textContent = actor.isDriver ? `${actor.name} (駕駛)` : actor.name;
    }

    if (!viewScope || (viewScope !== 'all' && !appState.members.some((m) => m.id === viewScope))) {
      viewScope = actor ? actor.id : 'all';
    }

    const stats = computeStatsForScope(viewScope);
    if (viewScope === 'all') {
      progressScopeTitle.textContent = '全團總準備進度';
    } else {
      const target = appState.members.find((m) => m.id === viewScope);
      progressScopeTitle.textContent = `${target ? target.name : ''} 應備進度`;
    }

    progressFraction.textContent = `${stats.done} / ${stats.total} 項已完成`;
    progressPercent.textContent = `${stats.percent}%`;
    mainProgressBar.setAttribute('aria-valuenow', String(stats.percent));

    const total = stats.total || 1;
    segPacked.style.width = `${(stats['已準備'] / total) * 100}%`;
    segCarry.style.width = `${(stats['隨身攜帶'] / total) * 100}%`;
    segExempt.style.width = `${(stats['免帶/已確認'] / total) * 100}%`;

    cntPacked.textContent = String(stats['已準備']);
    cntCarry.textContent = String(stats['隨身攜帶']);
    cntExempt.textContent = String(stats['免帶/已確認']);
    cntUnready.textContent = String(stats['未準備']);

    const allStats = computeStatsForScope('all');
    const tabsHtml = [
      ...appState.members.map((m) => {
        const ms = computeStatsForScope(m.id);
        const isActive = viewScope === m.id;
        return `
          <button type="button" class="member-tab ${isActive ? 'active' : ''}" data-scope="${escapeHtml(m.id)}" role="tab" aria-selected="${isActive}">
            <span class="member-tab-dot" style="background:${escapeHtml(m.color)}"></span>
            <span>${escapeHtml(m.name)}${m.isDriver ? ' (駕駛)' : ''}</span>
            <span class="member-tab-pct tabular">${ms.percent}%</span>
          </button>
        `;
      }),
      `
        <button type="button" class="member-tab ${viewScope === 'all' ? 'active' : ''}" data-scope="all" role="tab" aria-selected="${viewScope === 'all'}">
          <span>👥 全團總覽</span>
          <span class="member-tab-pct tabular">${allStats.percent}%</span>
        </button>
      `,
    ].join('');
    memberTabs.innerHTML = tabsHtml;
  }

  function getCategories() {
    if (!appState) return [];
    const seen = [];
    for (const item of appState.items) {
      if (!seen.includes(item.category)) seen.push(item.category);
    }
    return seen;
  }

  function renderOverviewAndCategoryPills() {
    if (!appState) return;
    tripSubtitle.textContent = appState.subtitle || '';

    const categories = getCategories();

    const pillsHtml = [
      `<button type="button" class="cat-pill ${categoryFilter === 'all' ? 'active' : ''}" data-cat="all">全部分區</button>`,
      ...categories.map((cat) => {
        const shortLabel = cat.replace(/^[一二三四五六七八九十]+、/, '');
        return `<button type="button" class="cat-pill ${categoryFilter === cat ? 'active' : ''}" data-cat="${escapeHtml(cat)}">${escapeHtml(shortLabel)}</button>`;
      }),
    ].join('');
    categoryPillsRow.innerHTML = pillsHtml;

    const statsCards = categories.map((cat) => {
      const catItems = appState.items.filter((x) => x.category === cat);
      let done = 0;
      let total = 0;
      for (const item of catItems) {
        if (viewScope === 'all') {
          if (item.ownerType === '各自') {
            for (const m of appState.members) {
              total += 1;
              if (isReadyStatus(getItemStatusForMember(item, m.id))) done += 1;
            }
          } else {
            total += 1;
            if (isReadyStatus(item.sharedStatus?.status)) done += 1;
          }
        } else {
          const member = appState.members.find((m) => m.id === viewScope);
          if (item.ownerType === '駕駛' && member && !member.isDriver) continue;
          total += 1;
          if (isReadyStatus(getItemStatusForMember(item, viewScope))) done += 1;
        }
      }
      const pct = total ? Math.round((done / total) * 100) : 0;
      return `
        <button type="button" class="cat-stat-card" data-jump-cat="${escapeHtml(cat)}">
          <div class="cat-stat-top">
            <span>${escapeHtml(cat)}</span>
            <span class="tabular">${done}/${total} (${pct}%)</span>
          </div>
          <div class="cat-stat-bar">
            <div class="cat-stat-fill" style="width:${pct}%"></div>
          </div>
        </button>
      `;
    });
    categoryStatsGrid.innerHTML = statsCards.join('');

    tipsList.innerHTML = (appState.tips || [])
      .map((t) => `<li>${escapeHtml(t)}</li>`)
      .join('');

    const selectEl = document.getElementById('newItemCategory');
    const currentVal = selectEl.value;
    selectEl.innerHTML = categories
      .map((cat) => `<option value="${escapeHtml(cat)}">${escapeHtml(cat)}</option>`)
      .join('');
    if (currentVal && categories.includes(currentVal)) {
      selectEl.value = currentVal;
    }
  }

  function isItemCompleteForCurrentView(item) {
    if (viewScope === 'all') {
      if (item.ownerType === '各自') {
        return appState.members.every((m) => isReadyStatus(getItemStatusForMember(item, m.id)));
      }
      return isReadyStatus(item.sharedStatus?.status);
    }
    return isReadyStatus(getItemStatusForMember(item, viewScope));
  }

  function itemMatchesFilters(item) {
    if (categoryFilter !== 'all' && item.category !== categoryFilter) return false;

    if (statusFilter === 'personal' && item.ownerType !== '各自') return false;
    if (statusFilter === 'shared' && item.ownerType === '各自') return false;
    if (statusFilter === 'unready' && isItemCompleteForCurrentView(item)) return false;
    if (statusFilter === 'ready' && !isItemCompleteForCurrentView(item)) return false;

    if (searchQuery.trim()) {
      const q = searchQuery.trim().toLowerCase();
      const hay = `${item.name} ${item.subcategory} ${item.category} ${item.notes} ${item.memo || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  }

  function renderStatusButtons(itemId, memberId, currentStatus) {
    return `
      <div class="status-pills-grid">
        ${STATUS_LIST.map((st) => `
          <button
            type="button"
            class="status-pill ${currentStatus === st ? 'selected' : ''}"
            data-item-id="${itemId}"
            data-member-id="${escapeHtml(memberId)}"
            data-status="${escapeHtml(st)}"
          >${escapeHtml(st)}</button>
        `).join('')}
      </div>
    `;
  }

  function renderItemCard(item) {
    const complete = isItemCompleteForCurrentView(item);
    let statusBlockHtml = '';

    if (item.ownerType === '各自') {
      if (viewScope === 'all') {
        statusBlockHtml = appState.members
          .map((m) => {
            const entry = item.statusByMember?.[m.id] || { status: '未準備' };
            const stamp = entry.updatedAt ? `${formatShortTime(entry.updatedAt)}` : '尚未登錄';
            return `
              <div class="member-status-row">
                <div class="member-row-label">
                  <span class="member-row-name">
                    <span class="member-tab-dot" style="background:${escapeHtml(m.color)}"></span>
                    ${escapeHtml(m.name)}
                  </span>
                  <span class="stamp-text">${escapeHtml(stamp)}</span>
                </div>
                ${renderStatusButtons(item.id, m.id, entry.status || '未準備')}
              </div>
            `;
          })
          .join('');
      } else {
        const target = appState.members.find((m) => m.id === viewScope) || getActiveMember();
        const entry = item.statusByMember?.[target.id] || { status: '未準備' };
        const stamp = entry.updatedAt
          ? `${entry.updatedBy || target.name} 於 ${formatShortTime(entry.updatedAt)} 登錄`
          : '尚未登錄';
        const others = appState.members.filter((m) => m.id !== target.id);
        const othersHtml = others.length
          ? `
            <div class="other-members-strip">
              <span>其他成員：</span>
              ${others
                .map((om) => {
                  const ost = getItemStatusForMember(item, om.id);
                  return `
                    <span class="other-member-chip">
                      <span class="member-tab-dot" style="background:${escapeHtml(om.color)}"></span>
                      <span>${escapeHtml(om.name)}：</span>
                      <span class="mini-status-tag" data-status="${escapeHtml(ost)}">${escapeHtml(ost)}</span>
                    </span>
                  `;
                })
                .join('')}
            </div>
          `
          : '';

        statusBlockHtml = `
          <div class="member-status-row">
            <div class="member-row-label">
              <span class="member-row-name">
                <span class="member-tab-dot" style="background:${escapeHtml(target.color)}"></span>
                ${escapeHtml(target.name)} 的狀態
              </span>
              <span class="stamp-text">${escapeHtml(stamp)}</span>
            </div>
            ${renderStatusButtons(item.id, target.id, entry.status || '未準備')}
          </div>
          ${othersHtml}
        `;
      }
    } else {
      const shared = item.sharedStatus || { status: '未準備' };
      const stamp = shared.updatedAt
        ? `由 ${shared.updatedBy || '成員'} 於 ${formatShortTime(shared.updatedAt)} 登錄`
        : '尚未登錄';
      statusBlockHtml = `
        <div class="member-status-row">
          <div class="member-row-label">
            <span class="member-row-name">${item.ownerType === '駕駛' ? '🚗 駕駛／車輛裝備' : '🤝 團隊共用裝備'}</span>
            <span class="stamp-text">${escapeHtml(stamp)}</span>
          </div>
          ${renderStatusButtons(item.id, '__shared__', shared.status || '未準備')}
        </div>
      `;
    }

    const memoText = item.memo ? `📝 備忘：${item.memo}` : '＋ 新增打包位置或備忘';

    return `
      <article class="item-card ${complete ? 'is-complete' : ''}" data-item-card="${item.id}">
        <div class="item-meta-row">
          <div class="item-badges">
            <span class="item-id tabular">#${String(item.id).padStart(2, '0')}</span>
            <span class="subcat-badge">${escapeHtml(item.subcategory)}</span>
            <span class="owner-badge owner-${escapeHtml(item.ownerType)}">${escapeHtml(item.ownerType)}</span>
          </div>
          <div style="display:flex;align-items:center;gap:6px;">
            ${item.qty ? `<span class="qty-badge">建議 ${escapeHtml(item.qty)}</span>` : ''}
            ${item.isCustom ? `<button type="button" class="delete-custom-btn" data-delete-id="${item.id}" title="刪除自訂項目">刪除</button>` : ''}
          </div>
        </div>
        <h3 class="item-title">${escapeHtml(item.name)}</h3>
        ${item.notes ? `<p class="item-notes">${escapeHtml(item.notes)}</p>` : ''}
        <div class="status-block">${statusBlockHtml}</div>
        <div class="memo-row">
          <button type="button" class="memo-trigger ${item.memo ? 'has-memo' : ''}" data-memo-id="${item.id}">
            ${escapeHtml(memoText)}
          </button>
        </div>
      </article>
    `;
  }

  function renderChecklist() {
    if (!appState) return;
    const filtered = appState.items.filter(itemMatchesFilters);
    if (!filtered.length) {
      checklistContainer.innerHTML = `
        <div class="empty-state">
          <p>找不到符合條件的物品項目</p>
          <button type="button" class="secondary-btn" id="resetFiltersBtn">顯示全部項目</button>
        </div>
      `;
      return;
    }

    const groups = new Map();
    for (const item of filtered) {
      if (!groups.has(item.category)) groups.set(item.category, []);
      groups.get(item.category).push(item);
    }

    const sectionsHtml = [];
    for (const [category, items] of groups.entries()) {
      const doneCount = items.filter(isItemCompleteForCurrentView).length;
      const allDone = doneCount === items.length;
      sectionsHtml.push(`
        <section class="category-section" data-category="${escapeHtml(category)}">
          <div class="category-header">
            <h2 class="category-title">${escapeHtml(category)}</h2>
            <span class="category-count-pill tabular ${allDone ? 'done' : ''}">${doneCount} / ${items.length}</span>
          </div>
          ${items.map(renderItemCard).join('')}
        </section>
      `);
    }
    checklistContainer.innerHTML = sectionsHtml.join('');
  }

  function renderAll() {
    renderHeaderAndProgress();
    renderOverviewAndCategoryPills();
    renderChecklist();
  }

  function persistLocalCache() {
    if (!appState) return;
    appState.updatedAt = new Date().toISOString();
    try {
      localStorage.setItem(LS_CACHE_KEY, JSON.stringify(appState));
    } catch {
      // ignore storage quota errors
    }
  }

  // URL #sync= encode/decode for peer-to-peer phone merging
  function toBase64Url(bytes) {
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function fromBase64Url(str) {
    const b64 = str.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((str.length + 3) % 4);
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  }

  function buildCompactSyncPayload() {
    const statusChanges = {};
    const customItems = [];
    for (const item of appState.items) {
      if (item.isCustom) customItems.push(item);
      if (item.ownerType === '各自') {
        const map = {};
        for (const [mid, entry] of Object.entries(item.statusByMember || {})) {
          if (entry && (entry.status !== '未準備' || entry.updatedAt)) {
            map[mid] = entry;
          }
        }
        if (Object.keys(map).length || item.memo) {
          statusChanges[item.id] = { m: map, memo: item.memo || '' };
        }
      } else {
        const s = item.sharedStatus;
        if ((s && (s.status !== '未準備' || s.updatedAt)) || item.memo) {
          statusChanges[item.id] = { s, memo: item.memo || '' };
        }
      }
    }
    return {
      v: 1,
      members: appState.members,
      changes: statusChanges,
      customItems,
    };
  }

  function mergeIncomingSyncPayload(payload) {
    if (!payload || !appState) return 0;
    let mergedCount = 0;

    if (Array.isArray(payload.members)) {
      for (const incM of payload.members) {
        if (!appState.members.some((m) => m.id === incM.id)) {
          appState.members.push(incM);
        }
      }
    }

    if (Array.isArray(payload.customItems)) {
      for (const ci of payload.customItems) {
        if (!appState.items.some((x) => Number(x.id) === Number(ci.id))) {
          appState.items.push(ci);
          mergedCount += 1;
        }
      }
    }

    const changes = payload.changes || {};
    for (const [idStr, diff] of Object.entries(changes)) {
      const item = appState.items.find((x) => Number(x.id) === Number(idStr));
      if (!item) continue;

      if (diff.memo && !item.memo) {
        item.memo = diff.memo;
      }

      if (item.ownerType === '各自' && diff.m) {
        if (!item.statusByMember) item.statusByMember = {};
        for (const [mid, incEntry] of Object.entries(diff.m)) {
          const curEntry = item.statusByMember[mid];
          const curTime = curEntry?.updatedAt || '';
          const incTime = incEntry?.updatedAt || '';
          if (incTime && (!curTime || incTime > curTime)) {
            item.statusByMember[mid] = incEntry;
            mergedCount += 1;
          }
        }
      } else if (diff.s) {
        const curTime = item.sharedStatus?.updatedAt || '';
        const incTime = diff.s?.updatedAt || '';
        if (incTime && (!curTime || incTime > curTime)) {
          item.sharedStatus = diff.s;
          mergedCount += 1;
        }
      }
    }

    if (mergedCount > 0) {
      persistLocalCache();
    }
    return mergedCount;
  }

  function applyHashSyncIfPresent() {
    const hash = window.location.hash || '';
    if (!hash.startsWith('#sync=')) return;
    try {
      const encoded = hash.slice(6);
      const bytes = fromBase64Url(encoded);
      const jsonStr = new TextDecoder().decode(bytes);
      const payload = JSON.parse(jsonStr);
      const count = mergeIncomingSyncPayload(payload);
      history.replaceState(null, '', window.location.pathname + window.location.search);
      if (count > 0) {
        showToast(`已合併旅伴的 ${count} 項最新準備紀錄！`);
      } else {
        showToast('目前清單已經是最新狀態');
      }
    } catch (err) {
      console.warn('無法解析同步連結:', err);
    }
  }

  async function bootApp() {
    // 1. Check if backend API exists
    let backendAvailable = false;
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 1600);
      const res = await fetch('./api/health', { cache: 'no-store', signal: ctrl.signal });
      clearTimeout(t);
      if (res.ok) {
        const ct = res.headers.get('content-type') || '';
        if (ct.includes('application/json')) {
          backendAvailable = true;
        }
      }
    } catch {
      backendAvailable = false;
    }

    isStaticMode = !backendAvailable;

    if (!isStaticMode) {
      await fetchStateFromServer();
      connectSSE();
    } else {
      const cached = localStorage.getItem(LS_CACHE_KEY);
      if (cached) {
        try {
          appState = JSON.parse(cached);
        } catch {
          appState = null;
        }
      }
      if (!appState) {
        const seedRes = await fetch('./checklist_seed.json', { cache: 'no-store' });
        const seed = await seedRes.json();
        appState = createInitialStateFromSeed(seed);
        persistLocalCache();
      }
      setSyncStatus('online', '本機已儲存');
    }

    applyHashSyncIfPresent();
    ensureValidActor();
    renderAll();
  }

  async function fetchStateFromServer() {
    try {
      const res = await fetch('./api/state', { cache: 'no-store' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      appState = await res.json();
      persistLocalCache();
      setSyncStatus('online', '已同步');
    } catch (err) {
      console.warn('無法連線伺服器，改用本機快取:', err);
      const cached = localStorage.getItem(LS_CACHE_KEY);
      if (cached) {
        appState = JSON.parse(cached);
        setSyncStatus('offline', '本機已儲存');
      } else {
        setSyncStatus('offline', '連線失敗');
      }
    }
  }

  function ensureValidActor() {
    if (!appState || !appState.members.length) return;
    if (!activeActorId || !appState.members.some((m) => m.id === activeActorId)) {
      activeActorId = appState.members[0].id;
      localStorage.setItem(LS_ACTOR_KEY, activeActorId);
      if (!viewScope) {
        viewScope = activeActorId;
        localStorage.setItem(LS_VIEW_KEY, viewScope);
      }
      openIdentityModal();
    }
  }

  function connectSSE() {
    if (isStaticMode) return;
    if (eventSource) eventSource.close();
    try {
      eventSource = new EventSource('./api/events');
      eventSource.addEventListener('connected', () => {
        setSyncStatus('online', '已連線');
      });
      eventSource.addEventListener('state_updated', (ev) => {
        try {
          const info = JSON.parse(ev.data);
          if (!appState || info.updatedAt !== appState.updatedAt) {
            fetchStateFromServer().then(renderAll);
          }
        } catch {
          fetchStateFromServer().then(renderAll);
        }
      });
      eventSource.onerror = () => {
        setSyncStatus('offline', '重連中');
      };
    } catch {
      // ignore
    }
  }

  async function updateItemStatus(itemId, memberId, status) {
    const actor = getActiveMember();
    const item = appState.items.find((x) => Number(x.id) === Number(itemId));
    if (!item) return;

    const now = new Date().toISOString();
    const actorName = actor ? actor.name : '成員';
    if (item.ownerType === '各自') {
      if (!item.statusByMember) item.statusByMember = {};
      const prev = item.statusByMember[memberId]?.status || '未準備';
      item.statusByMember[memberId] = {
        status,
        updatedAt: now,
        updatedBy: actorName,
      };
      if (isStaticMode && prev !== status) {
        const tm = appState.members.find((m) => m.id === memberId);
        pushLocalActivity({
          actorName,
          targetName: tm ? tm.name : '',
          itemId: item.id,
          itemName: item.name,
          status,
        });
      }
    } else {
      const prev = item.sharedStatus?.status || '未準備';
      item.sharedStatus = {
        status,
        updatedAt: now,
        updatedBy: actorName,
      };
      if (isStaticMode && prev !== status) {
        pushLocalActivity({
          actorName,
          targetName: item.ownerType,
          itemId: item.id,
          itemName: item.name,
          status,
        });
      }
    }
    persistLocalCache();
    renderAll();

    if (isStaticMode) {
      setSyncStatus('online', '已自動儲存');
      return;
    }

    try {
      const res = await fetch('./api/item-status', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          itemId,
          memberId: memberId === '__shared__' ? null : memberId,
          actorId: actor ? actor.id : null,
          status,
        }),
      });
      if (!res.ok) throw new Error('更新失敗');
      const data = await res.json();
      appState = data.state;
      persistLocalCache();
      setSyncStatus('online', '已儲存');
      renderAll();
    } catch {
      setSyncStatus('offline', '暫存本機');
      showToast('已儲存於本機');
    }
  }

  function downloadClientCsv() {
    if (!appState) return;
    const escapeCsv = (val) => {
      const s = String(val ?? '');
      return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const memberCols = appState.members.map((m) => `${m.name}狀態`);
    const headers = [
      '項次',
      '裝備分區',
      '子分類',
      '物品名稱',
      '建議數量',
      '負責／歸屬',
      ...memberCols,
      '共用／駕駛狀態',
      '個人／行李備忘',
      '適用行程與備註說明',
    ];
    const rows = [headers.map(escapeCsv).join(',')];
    for (const item of appState.items) {
      const mStatuses = appState.members.map((m) =>
        item.ownerType === '各自' ? getItemStatusForMember(item, m.id) : '-'
      );
      const sharedSt = item.ownerType === '各自' ? '-' : (item.sharedStatus?.status || '未準備');
      rows.push(
        [
          item.id,
          item.category,
          item.subcategory,
          item.name,
          item.qty,
          item.ownerType,
          ...mStatuses,
          sharedSt,
          item.memo || '',
          item.notes || '',
        ]
          .map(escapeCsv)
          .join(',')
      );
    }
    const blob = new Blob(['\uFEFF' + rows.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'travel-checklist-status.csv';
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    showToast('已匯出 CSV 報表');
  }

  function openModal(id) {
    document.getElementById(id).hidden = false;
  }

  function closeModal(id) {
    document.getElementById(id).hidden = true;
  }

  function openIdentityModal() {
    if (!appState) return;
    identityChoiceList.innerHTML = appState.members
      .map((m) => {
        const ms = computeStatsForScope(m.id);
        const selected = m.id === activeActorId;
        return `
          <button type="button" class="identity-choice-btn ${selected ? 'selected' : ''}" data-pick-actor="${escapeHtml(m.id)}">
            <span class="identity-choice-left">
              <span class="member-tab-dot" style="width:11px;height:11px;background:${escapeHtml(m.color)}"></span>
              <span>${escapeHtml(m.name)}${m.isDriver ? '（駕駛）' : ''}</span>
            </span>
            <span class="tabular" style="font-size:13px;color:var(--text-secondary);">進度 ${ms.percent}%</span>
          </button>
        `;
      })
      .join('');
    openModal('identityModal');
  }

  function openMembersModal() {
    if (!appState) return;
    renderMembersEditor(appState.members);
    openModal('membersModal');
  }

  function renderMembersEditor(members) {
    membersEditorList.innerHTML = members
      .map(
        (m, idx) => `
        <div class="member-edit-row" data-member-id="${escapeHtml(m.id)}">
          <input type="text" class="member-name-input" value="${escapeHtml(m.name)}" placeholder="成員名稱" maxlength="20" required />
          <label class="driver-radio-label">
            <input type="radio" name="driverPick" value="${idx}" ${m.isDriver ? 'checked' : ''} />
            駕駛
          </label>
          ${members.length > 1 ? `<button type="button" class="remove-member-btn" data-remove-idx="${idx}" title="移除">✕</button>` : ''}
        </div>
      `
      )
      .join('');
  }

  function openActivityModal() {
    if (!appState) return;
    const logs = appState.activityLog || [];
    if (!logs.length) {
      activityList.innerHTML = '<p style="color:var(--text-muted);font-size:13px;">尚無更新紀錄，點擊任一物品狀態即可開始登錄。</p>';
    } else {
      activityList.innerHTML = logs
        .map(
          (log) => `
          <div class="activity-item">
            <div>
              <strong>${escapeHtml(log.actorName)}</strong> 將
              <strong>${escapeHtml(log.itemName)}</strong>
              ${log.targetName && log.targetName !== log.actorName ? `（${escapeHtml(log.targetName)}）` : ''}
              設為 <span class="mini-status-tag" data-status="${escapeHtml(log.status)}">${escapeHtml(log.status)}</span>
            </div>
            <div class="activity-time tabular">${escapeHtml(formatShortTime(log.at))}</div>
          </div>
        `
        )
        .join('');
    }
    openModal('activityModal');
  }

  // Event Listeners
  openMemberModalBtn.addEventListener('click', openIdentityModal);

  identityChoiceList.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-pick-actor]');
    if (!btn) return;
    activeActorId = btn.dataset.pickActor;
    localStorage.setItem(LS_ACTOR_KEY, activeActorId);
    viewScope = activeActorId;
    localStorage.setItem(LS_VIEW_KEY, viewScope);
    closeModal('identityModal');
    renderAll();
    const actor = getActiveMember();
    showToast(`已切換為「${actor ? actor.name : ''}」`);
  });

  document.getElementById('switchToManageMembersBtn').addEventListener('click', () => {
    closeModal('identityModal');
    openMembersModal();
  });

  document.getElementById('manageMembersBtn').addEventListener('click', openMembersModal);
  document.getElementById('openActivityBtn').addEventListener('click', openActivityModal);
  document.getElementById('openAddModalBtn').addEventListener('click', () => openModal('addItemModal'));
  document.getElementById('exportCsvBtn').addEventListener('click', () => {
    if (!isStaticMode) {
      window.location.href = './api/export/csv';
    } else {
      downloadClientCsv();
    }
  });

  document.getElementById('shareSyncBtn').addEventListener('click', async () => {
    if (!appState) return;
    const payload = buildCompactSyncPayload();
    const bytes = new TextEncoder().encode(JSON.stringify(payload));
    const syncUrl = `${window.location.origin}${window.location.pathname}#sync=${toBase64Url(bytes)}`;
    const actor = getActiveMember();
    const shareTitle = '合歡山・南投・高雄 9日自駕裝備進度同步';
    const shareText = `${actor ? actor.name : '旅伴'} 分享了最新的攜帶物品準備進度，點擊連結即可自動合併更新：`;

    if (navigator.share) {
      try {
        await navigator.share({ title: shareTitle, text: shareText, url: syncUrl });
        showToast('已傳送同步連結');
        return;
      } catch (err) {
        if (err && err.name === 'AbortError') return;
      }
    }
    try {
      await navigator.clipboard.writeText(syncUrl);
      showToast('已複製同步連結！可貼到 LINE 傳給旅伴合併');
    } catch {
      prompt('請複製下方連結傳給旅伴合併進度：', syncUrl);
    }
  });

  memberTabs.addEventListener('click', (e) => {
    const tab = e.target.closest('.member-tab');
    if (!tab) return;
    viewScope = tab.dataset.scope;
    localStorage.setItem(LS_VIEW_KEY, viewScope);
    renderAll();
  });

  overviewToggleBtn.addEventListener('click', () => {
    const isHidden = overviewBody.hidden;
    overviewBody.hidden = !isHidden;
    overviewToggleBtn.setAttribute('aria-expanded', String(isHidden));
    overviewChevron.textContent = isHidden ? '收合 ▴' : '展開 ▾';
  });

  categoryStatsGrid.addEventListener('click', (e) => {
    const card = e.target.closest('[data-jump-cat]');
    if (!card) return;
    categoryFilter = card.dataset.jumpCat;
    renderAll();
    const sec = checklistContainer.querySelector(`[data-category="${CSS.escape(categoryFilter)}"]`);
    if (sec) sec.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });

  searchInput.addEventListener('input', () => {
    searchQuery = searchInput.value;
    clearSearchBtn.hidden = !searchQuery;
    renderChecklist();
  });

  clearSearchBtn.addEventListener('click', () => {
    searchQuery = '';
    searchInput.value = '';
    clearSearchBtn.hidden = true;
    renderChecklist();
  });

  statusFilterRow.addEventListener('click', (e) => {
    const chip = e.target.closest('.filter-chip');
    if (!chip) return;
    statusFilter = chip.dataset.filter;
    for (const el of statusFilterRow.querySelectorAll('.filter-chip')) {
      el.classList.toggle('active', el === chip);
    }
    renderChecklist();
  });

  categoryPillsRow.addEventListener('click', (e) => {
    const pill = e.target.closest('.cat-pill');
    if (!pill) return;
    categoryFilter = pill.dataset.cat;
    renderAll();
  });

  checklistContainer.addEventListener('click', async (e) => {
    const statusBtn = e.target.closest('.status-pill');
    if (statusBtn) {
      const itemId = Number(statusBtn.dataset.itemId);
      const memberId = statusBtn.dataset.memberId;
      const status = statusBtn.dataset.status;
      updateItemStatus(itemId, memberId, status);
      return;
    }

    const memoBtn = e.target.closest('[data-memo-id]');
    if (memoBtn) {
      const itemId = Number(memoBtn.dataset.memoId);
      const item = appState.items.find((x) => Number(x.id) === itemId);
      if (!item) return;
      const next = prompt(`「${item.name}」的打包位置或備忘（留空可清除）：`, item.memo || '');
      if (next === null) return;
      item.memo = next.trim();
      persistLocalCache();
      renderChecklist();
      if (!isStaticMode) {
        try {
          await fetch('./api/item-memo', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ itemId, memo: item.memo }),
          });
        } catch {
          // keep local
        }
      }
      showToast('已更新備忘');
      return;
    }

    const delBtn = e.target.closest('[data-delete-id]');
    if (delBtn) {
      const id = Number(delBtn.dataset.deleteId);
      if (!confirm('確定要刪除這個自訂新增的物品嗎？')) return;
      if (isStaticMode) {
        appState.items = appState.items.filter((x) => Number(x.id) !== id);
        persistLocalCache();
        renderAll();
        showToast('已刪除自訂物品');
        return;
      }
      try {
        const res = await fetch(`./api/items/${id}`, { method: 'DELETE' });
        if (res.ok) {
          const data = await res.json();
          appState = data.state;
          persistLocalCache();
          renderAll();
          showToast('已刪除自訂物品');
        }
      } catch {
        showToast('刪除失敗，請檢查網路連線');
      }
      return;
    }

    if (e.target.id === 'resetFiltersBtn') {
      statusFilter = 'all';
      categoryFilter = 'all';
      searchQuery = '';
      searchInput.value = '';
      clearSearchBtn.hidden = true;
      for (const el of statusFilterRow.querySelectorAll('.filter-chip')) {
        el.classList.toggle('active', el.dataset.filter === 'all');
      }
      renderAll();
    }
  });

  document.addEventListener('click', (e) => {
    const closeBtn = e.target.closest('[data-close]');
    if (closeBtn) {
      closeModal(closeBtn.dataset.close);
      return;
    }
    if (e.target.classList.contains('modal-backdrop')) {
      e.target.hidden = true;
    }
  });

  function collectEditorMembers() {
    const rows = [...membersEditorList.querySelectorAll('.member-edit-row')];
    const palette = ['#1E4D3B', '#0369A1', '#B45309', '#7C3AED', '#BE123C'];
    return rows.map((row, idx) => {
      const orig = appState.members.find((m) => m.id === row.dataset.memberId);
      return {
        id: row.dataset.memberId,
        name: row.querySelector('.member-name-input').value.trim() || `旅伴 ${idx + 1}`,
        isDriver: row.querySelector('input[type="radio"]').checked,
        color: orig?.color || palette[idx % palette.length],
      };
    });
  }

  document.getElementById('addMemberRowBtn').addEventListener('click', () => {
    const current = collectEditorMembers();
    if (current.length >= 8) {
      showToast('最多支援 8 位成員');
      return;
    }
    const palette = ['#1E4D3B', '#0369A1', '#B45309', '#7C3AED', '#BE123C'];
    const idx = current.length + 1;
    current.push({
      id: `m_${Date.now().toString(36)}`,
      name: `旅伴 ${String.fromCharCode(64 + idx)}`,
      isDriver: false,
      color: palette[(idx - 1) % palette.length],
    });
    renderMembersEditor(current);
  });

  membersEditorList.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-remove-idx]');
    if (!btn) return;
    const idx = Number(btn.dataset.removeIdx);
    const current = collectEditorMembers();
    current.splice(idx, 1);
    if (!current.some((m) => m.isDriver) && current[0]) current[0].isDriver = true;
    renderMembersEditor(current);
  });

  membersForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const updatedMembers = collectEditorMembers();
    if (!updatedMembers.some((m) => m.isDriver) && updatedMembers[0]) {
      updatedMembers[0].isDriver = true;
    }

    if (isStaticMode) {
      appState.members = updatedMembers;
      for (const item of appState.items) {
        if (item.ownerType === '各自') {
          if (!item.statusByMember) item.statusByMember = {};
          for (const m of updatedMembers) {
            if (!item.statusByMember[m.id]) {
              item.statusByMember[m.id] = { status: '未準備', updatedAt: null, updatedBy: null };
            }
          }
        }
      }
      persistLocalCache();
      if (!appState.members.some((m) => m.id === activeActorId)) {
        activeActorId = appState.members[0].id;
        localStorage.setItem(LS_ACTOR_KEY, activeActorId);
      }
      if (viewScope !== 'all' && !appState.members.some((m) => m.id === viewScope)) {
        viewScope = activeActorId;
        localStorage.setItem(LS_VIEW_KEY, viewScope);
      }
      closeModal('membersModal');
      renderAll();
      showToast('已更新成員名單');
      return;
    }

    try {
      const res = await fetch('./api/members', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ members: updatedMembers }),
      });
      if (!res.ok) throw new Error('儲存失敗');
      const data = await res.json();
      appState = data.state;
      persistLocalCache();
      if (!appState.members.some((m) => m.id === activeActorId)) {
        activeActorId = appState.members[0].id;
        localStorage.setItem(LS_ACTOR_KEY, activeActorId);
      }
      if (viewScope !== 'all' && !appState.members.some((m) => m.id === viewScope)) {
        viewScope = activeActorId;
        localStorage.setItem(LS_VIEW_KEY, viewScope);
      }
      closeModal('membersModal');
      renderAll();
      showToast('已更新成員名單');
    } catch {
      showToast('儲存失敗，請稍後再試');
    }
  });

  addItemForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const actor = getActiveMember();
    const payload = {
      name: document.getElementById('newItemName').value.trim(),
      category: document.getElementById('newItemCategory').value,
      ownerType: document.getElementById('newItemOwner').value,
      subcategory: document.getElementById('newItemSubcat').value.trim() || '自訂補充',
      qty: document.getElementById('newItemQty').value.trim() || '1 份',
      notes: document.getElementById('newItemNotes').value.trim(),
      actorName: actor ? actor.name : '成員',
    };

    if (isStaticMode) {
      const maxId = appState.items.reduce((max, x) => Math.max(max, Number(x.id) || 0), 0);
      const statusByMember = {};
      if (payload.ownerType === '各自') {
        for (const m of appState.members) {
          statusByMember[m.id] = { status: '未準備', updatedAt: null, updatedBy: null };
        }
      }
      const newItem = {
        id: maxId + 1,
        category: payload.category,
        subcategory: payload.subcategory,
        name: payload.name,
        qty: payload.qty,
        ownerType: payload.ownerType,
        defaultStatus: '未準備',
        notes: payload.notes,
        memo: '',
        isCustom: true,
        statusByMember,
        sharedStatus: { status: '未準備', updatedAt: null, updatedBy: null },
      };
      appState.items.push(newItem);
      pushLocalActivity({
        actorName: payload.actorName,
        targetName: payload.ownerType,
        itemId: newItem.id,
        itemName: `新增：${newItem.name}`,
        status: '未準備',
      });
      persistLocalCache();
      addItemForm.reset();
      closeModal('addItemModal');
      renderAll();
      showToast(`已新增「${payload.name}」`);
      return;
    }

    try {
      const res = await fetch('./api/items', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (!res.ok) throw new Error('新增失敗');
      const data = await res.json();
      appState = data.state;
      persistLocalCache();
      addItemForm.reset();
      closeModal('addItemModal');
      renderAll();
      showToast(`已新增「${payload.name}」`);
    } catch {
      showToast('新增失敗，請稍後再試');
    }
  });

  bootApp();
})();
