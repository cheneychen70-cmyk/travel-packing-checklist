const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = Number(process.env.PORT) || 3000;
const HOST = process.env.HOST || '0.0.0.0';
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const PUBLIC_DIR = path.join(__dirname, 'public');
const SEED_PATH = path.join(__dirname, 'data', 'checklist_seed.json');
const STATE_PATH = path.join(DATA_DIR, 'state.json');

const VALID_STATUSES = ['未準備', '已準備', '隨身攜帶', '免帶/已確認'];

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function ensureDir(dirPath) {
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true });
  }
}

function loadSeed() {
  return JSON.parse(fs.readFileSync(SEED_PATH, 'utf8'));
}

function createInitialState() {
  const seed = loadSeed();
  const defaultMembers = [
    { id: 'm1', name: '旅伴 A', isDriver: true, color: '#1E4D3B' },
    { id: 'm2', name: '旅伴 B', isDriver: false, color: '#0369A1' },
  ];
  const now = new Date().toISOString();

  const items = seed.items.map((item) => {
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
    statuses: VALID_STATUSES,
    tips: seed.tips || [],
    members: defaultMembers,
    items,
    updatedAt: now,
    activityLog: [],
  };
}

function loadState() {
  ensureDir(DATA_DIR);
  if (!fs.existsSync(STATE_PATH)) {
    const initial = createInitialState();
    saveState(initial);
    return initial;
  }
  try {
    const raw = fs.readFileSync(STATE_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.items) || !Array.isArray(parsed.members)) {
      throw new Error('Corrupt state structure');
    }
    return parsed;
  } catch (err) {
    console.error('Failed to read state.json, backing up and reinitializing:', err);
    const backupPath = `${STATE_PATH}.bak.${Date.now()}`;
    if (fs.existsSync(STATE_PATH)) {
      fs.copyFileSync(STATE_PATH, backupPath);
    }
    const initial = createInitialState();
    saveState(initial);
    return initial;
  }
}

function saveState(state) {
  ensureDir(DATA_DIR);
  state.updatedAt = new Date().toISOString();
  const tmpPath = `${STATE_PATH}.tmp.${process.pid}`;
  fs.writeFileSync(tmpPath, JSON.stringify(state, null, 2), 'utf8');
  fs.renameSync(tmpPath, STATE_PATH);
}

let state = loadState();
const sseClients = new Set();

function broadcastState(eventType = 'state_updated') {
  const payload = `event: ${eventType}\ndata: ${JSON.stringify({ updatedAt: state.updatedAt })}\n\n`;
  for (const res of sseClients) {
    try {
      res.write(payload);
    } catch {
      sseClients.delete(res);
    }
  }
}

function pushActivity(entry) {
  if (!Array.isArray(state.activityLog)) state.activityLog = [];
  state.activityLog.unshift({
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    at: new Date().toISOString(),
    ...entry,
  });
  if (state.activityLog.length > 80) {
    state.activityLog.length = 80;
  }
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
      if (body.length > 1024 * 1024) {
        reject(new Error('Request body too large'));
        req.destroy();
      }
    });
    req.on('end', () => {
      if (!body.trim()) return resolve({});
      try {
        resolve(JSON.parse(body));
      } catch {
        reject(new Error('Invalid JSON'));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, statusCode, data) {
  const body = JSON.stringify(data);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function escapeCsv(val) {
  const s = String(val ?? '');
  if (/[",\n\r]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function buildCsvExport() {
  const memberCols = state.members.map((m) => `${m.name}狀態`);
  const headers = [
    '項次',
    '裝備分區',
    '子分類',
    '物品名稱',
    '建議數量',
    '負責／歸屬',
    ...memberCols,
    '共用／駕駛狀態',
    '最後更新人員',
    '最後更新時間',
    '個人／行李備忘',
    '適用行程與備註說明',
  ];

  const rows = [headers.map(escapeCsv).join(',')];
  for (const item of state.items) {
    const memberStatuses = state.members.map((m) => {
      if (item.ownerType === '各自') {
        return item.statusByMember?.[m.id]?.status || '未準備';
      }
      return '-';
    });
    const sharedStatus = item.ownerType === '各自' ? '-' : (item.sharedStatus?.status || '未準備');

    let lastUpdatedBy = '';
    let lastUpdatedAt = '';
    if (item.ownerType === '各自') {
      const updates = Object.values(item.statusByMember || {}).filter((x) => x && x.updatedAt);
      updates.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
      if (updates[0]) {
        lastUpdatedBy = updates[0].updatedBy || '';
        lastUpdatedAt = updates[0].updatedAt || '';
      }
    } else {
      lastUpdatedBy = item.sharedStatus?.updatedBy || '';
      lastUpdatedAt = item.sharedStatus?.updatedAt || '';
    }

    rows.push(
      [
        item.id,
        item.category,
        item.subcategory,
        item.name,
        item.qty,
        item.ownerType,
        ...memberStatuses,
        sharedStatus,
        lastUpdatedBy,
        lastUpdatedAt,
        item.memo || '',
        item.notes || '',
      ]
        .map(escapeCsv)
        .join(',')
    );
  }
  return '\uFEFF' + rows.join('\r\n');
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = decodeURIComponent(url.pathname);

  // API endpoints
  if (pathname === '/api/health' && req.method === 'GET') {
    return sendJson(res, 200, { ok: true, updatedAt: state.updatedAt });
  }

  if (pathname === '/api/state' && req.method === 'GET') {
    return sendJson(res, 200, state);
  }

  if (pathname === '/api/events' && req.method === 'GET') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    });
    res.write(`event: connected\ndata: ${JSON.stringify({ updatedAt: state.updatedAt })}\n\n`);
    sseClients.add(res);
    const keepAlive = setInterval(() => {
      try {
        res.write(': ping\n\n');
      } catch {
        clearInterval(keepAlive);
      }
    }, 25000);
    req.on('close', () => {
      clearInterval(keepAlive);
      sseClients.delete(res);
    });
    return;
  }

  if (pathname === '/api/item-status' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const { itemId, memberId, actorId, status } = body;
      if (!VALID_STATUSES.includes(status)) {
        return sendJson(res, 400, { error: '無效的準備狀態' });
      }
      const item = state.items.find((x) => Number(x.id) === Number(itemId));
      if (!item) {
        return sendJson(res, 404, { error: '找不到該物品項目' });
      }

      const actor = state.members.find((m) => m.id === actorId) || state.members.find((m) => m.id === memberId);
      const actorName = actor ? actor.name : '成員';
      const now = new Date().toISOString();

      if (item.ownerType === '各自') {
        const targetMember = state.members.find((m) => m.id === memberId);
        if (!targetMember) {
          return sendJson(res, 400, { error: '請指定要更新的人員' });
        }
        if (!item.statusByMember) item.statusByMember = {};
        const prev = item.statusByMember[targetMember.id]?.status || '未準備';
        item.statusByMember[targetMember.id] = {
          status,
          updatedAt: now,
          updatedBy: actorName,
        };
        if (prev !== status) {
          pushActivity({
            actorName,
            targetName: targetMember.name,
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
        if (prev !== status) {
          pushActivity({
            actorName,
            targetName: item.ownerType,
            itemId: item.id,
            itemName: item.name,
            status,
          });
        }
      }

      saveState(state);
      broadcastState();
      return sendJson(res, 200, { ok: true, state });
    } catch (err) {
      return sendJson(res, 400, { error: err.message });
    }
  }

  if (pathname === '/api/item-memo' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const { itemId, memo } = body;
      const item = state.items.find((x) => Number(x.id) === Number(itemId));
      if (!item) return sendJson(res, 404, { error: '找不到該物品項目' });
      item.memo = String(memo ?? '').slice(0, 200);
      saveState(state);
      broadcastState();
      return sendJson(res, 200, { ok: true, state });
    } catch (err) {
      return sendJson(res, 400, { error: err.message });
    }
  }

  if (pathname === '/api/members' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      if (!Array.isArray(body.members) || body.members.length === 0) {
        return sendJson(res, 400, { error: '至少需要一位同行成員' });
      }
      const palette = ['#1E4D3B', '#0369A1', '#B45309', '#7C3AED', '#BE123C'];
      const cleaned = body.members.slice(0, 8).map((m, idx) => ({
        id: String(m.id || `m${idx + 1}`).replace(/[^a-zA-Z0-9_-]/g, ''),
        name: String(m.name || `旅伴 ${idx + 1}`).trim().slice(0, 20) || `旅伴 ${idx + 1}`,
        isDriver: Boolean(m.isDriver),
        color: m.color || palette[idx % palette.length],
      }));
      if (!cleaned.some((m) => m.isDriver)) {
        cleaned[0].isDriver = true;
      }

      state.members = cleaned;
      for (const item of state.items) {
        if (item.ownerType === '各自') {
          if (!item.statusByMember) item.statusByMember = {};
          for (const m of cleaned) {
            if (!item.statusByMember[m.id]) {
              item.statusByMember[m.id] = {
                status: '未準備',
                updatedAt: null,
                updatedBy: null,
              };
            }
          }
        }
      }

      saveState(state);
      broadcastState();
      return sendJson(res, 200, { ok: true, state });
    } catch (err) {
      return sendJson(res, 400, { error: err.message });
    }
  }

  if (pathname === '/api/items' && req.method === 'POST') {
    try {
      const body = await readJsonBody(req);
      const name = String(body.name || '').trim();
      const category = String(body.category || '').trim();
      const subcategory = String(body.subcategory || '自訂補充').trim();
      const qty = String(body.qty || '1 份').trim();
      const ownerType = ['各自', '共用', '駕駛'].includes(body.ownerType) ? body.ownerType : '各自';
      const notes = String(body.notes || '').trim();
      const actorName = String(body.actorName || '成員').trim();

      if (!name || !category) {
        return sendJson(res, 400, { error: '請填寫物品名稱與裝備分區' });
      }

      const maxId = state.items.reduce((max, x) => Math.max(max, Number(x.id) || 0), 0);
      const statusByMember = {};
      if (ownerType === '各自') {
        for (const m of state.members) {
          statusByMember[m.id] = { status: '未準備', updatedAt: null, updatedBy: null };
        }
      }
      const newItem = {
        id: maxId + 1,
        category,
        subcategory: subcategory || '自訂補充',
        name,
        qty: qty || '1 份',
        ownerType,
        defaultStatus: '未準備',
        notes,
        memo: '',
        isCustom: true,
        statusByMember,
        sharedStatus: { status: '未準備', updatedAt: null, updatedBy: null },
      };
      state.items.push(newItem);
      pushActivity({
        actorName,
        targetName: ownerType,
        itemId: newItem.id,
        itemName: `新增：${newItem.name}`,
        status: '未準備',
      });
      saveState(state);
      broadcastState();
      return sendJson(res, 201, { ok: true, item: newItem, state });
    } catch (err) {
      return sendJson(res, 400, { error: err.message });
    }
  }

  if (pathname.startsWith('/api/items/') && req.method === 'DELETE') {
    const id = Number(pathname.split('/').pop());
    const idx = state.items.findIndex((x) => Number(x.id) === id && x.isCustom);
    if (idx === -1) {
      return sendJson(res, 404, { error: '僅能刪除自訂新增的物品' });
    }
    state.items.splice(idx, 1);
    saveState(state);
    broadcastState();
    return sendJson(res, 200, { ok: true, state });
  }

  if (pathname === '/api/export/csv' && req.method === 'GET') {
    const csv = buildCsvExport();
    res.writeHead(200, {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': 'attachment; filename="travel-checklist-status.csv"',
    });
    return res.end(csv);
  }

  // Static files
  let filePath = path.join(PUBLIC_DIR, pathname === '/' ? 'index.html' : pathname);
  if (!filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    return res.end('Forbidden');
  }
  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    filePath = path.join(PUBLIC_DIR, 'index.html');
  }
  const ext = path.extname(filePath).toLowerCase();
  res.writeHead(200, {
    'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
    'Cache-Control': ext === '.html' ? 'no-store' : 'public, max-age=300',
  });
  fs.createReadStream(filePath).pipe(res);
});

server.listen(PORT, HOST, () => {
  console.log(`Travel Checklist Server running at http://${HOST}:${PORT}`);
  console.log(`Persistent state file: ${STATE_PATH}`);
});
