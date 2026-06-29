/* ============================================
   个人网站 - 交互脚本
   存储层：File System Access API（本地文件系统）+ works.json
   前台渲染直接用相对路径，兼容 Live Server / GitHub Pages
   ============================================ */

// ===== 配置 =====
const ADMIN_PASSWORD = '19959604';

// ===== 全局状态 =====
let cachedItems = { video: [], audio: [], image: [] };
let dirHandle = null;
let fsReady = false;

// ============================================
// IndexedDB：持久化目录句柄（跨会话记住授权）
// ============================================
const DB_NAME = 'my_site_fs';
const DB_VERSION = 1;
const STORE_NAME = 'handles';

function openDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE_NAME)) {
        req.result.createObjectStore(STORE_NAME);
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function saveDirHandle(handle) {
  const db = await openDB();
  const tx = db.transaction(STORE_NAME, 'readwrite');
  tx.objectStore(STORE_NAME).put(handle, 'dirHandle');
  await new Promise(r => { tx.oncomplete = r; tx.onerror = r; });
}

async function loadDirHandle() {
  try {
    const db = await openDB();
    const tx = db.transaction(STORE_NAME, 'readonly');
    const req = tx.objectStore(STORE_NAME).get('dirHandle');
    return new Promise((resolve, reject) => {
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  } catch (e) { return null; }
}

// ============================================
// 文件系统操作
// ============================================

/** 初始化文件系统：尝试恢复已保存的目录句柄 */
async function initFileSystem() {
  const saved = await loadDirHandle();
  if (!saved) return false;
  try {
    const opts = { mode: 'readwrite' };
    let ok = await saved.queryPermission(opts);
    if (ok !== 'granted') {
      ok = await saved.requestPermission(opts);
    }
    if (ok === 'granted') {
      dirHandle = saved;
      fsReady = true;
      updateFsStatus();
      return true;
    }
  } catch (e) { /* 权限被撤销 */ }
  return false;
}

/** 让用户选择项目根文件夹 */
async function selectFolder() {
  if (!window.showDirectoryPicker) {
    alert('当前浏览器不支持 File System Access API。\n请使用 Chrome / Edge 打开此页面。');
    return false;
  }
  try {
    const handle = await window.showDirectoryPicker({ mode: 'readwrite' });
    dirHandle = handle;
    fsReady = true;
    await saveDirHandle(handle);
    updateFsStatus();
    // 确保障 works/ 和 data/ 目录存在
    await ensureDirs();
    return true;
  } catch (e) {
    // 用户取消选择
    return false;
  }
}

async function ensureDirs() {
  if (!dirHandle) return;
  try { await dirHandle.getDirectoryHandle('works', { create: true }); } catch (e) { }
  try { await dirHandle.getDirectoryHandle('data', { create: true }); } catch (e) { }
}

/** 通过文件系统读取 works.json */
async function readWorksJson() {
  if (!dirHandle) return [];
  try {
    const dataDir = await dirHandle.getDirectoryHandle('data');
    let fileHandle;
    try {
      fileHandle = await dataDir.getFileHandle('works.json');
    } catch (e) {
      // 文件不存在，创建一个空的
      fileHandle = await dataDir.getFileHandle('works.json', { create: true });
      const w = await fileHandle.createWritable();
      await w.write('[]');
      await w.close();
      return [];
    }
    const file = await fileHandle.getFile();
    const text = await file.text();
    return JSON.parse(text);
  } catch (e) {
    console.warn('读取 works.json 失败:', e);
    return [];
  }
}

/** 通过文件系统写入 works.json */
async function writeWorksJson(data) {
  if (!dirHandle) throw new Error('未选择项目文件夹');
  const dataDir = await dirHandle.getDirectoryHandle('data', { create: true });
  const fileHandle = await dataDir.getFileHandle('works.json', { create: true });
  const writable = await fileHandle.createWritable();
  await writable.write(JSON.stringify(data, null, 2));
  await writable.close();
}

/** 保存文件到 works/ 目录，返回相对路径 */
async function saveToWorks(filename, blob) {
  if (!dirHandle) throw new Error('未选择项目文件夹');
  const worksDir = await dirHandle.getDirectoryHandle('works', { create: true });
  const fileHandle = await worksDir.getFileHandle(filename, { create: true });
  const writable = await fileHandle.createWritable();
  await writable.write(blob);
  await writable.close();
  return 'works/' + filename;
}

/** 根据文件名获取扩展名 */
function getExt(filename) {
  const dot = filename.lastIndexOf('.');
  return dot > -1 ? filename.slice(dot) : '';
}

/** 根据 MIME 获取扩展名 */
function extFromMime(mime) {
  const map = {
    'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp', 'image/gif': '.gif',
    'video/mp4': '.mp4', 'video/webm': '.webm', 'video/quicktime': '.mov',
    'audio/mpeg': '.mp3', 'audio/wav': '.wav', 'audio/flac': '.flac', 'audio/ogg': '.ogg', 'audio/mp4': '.m4a'
  };
  return map[mime] || '.bin';
}

/** 更新文件夹连接状态显示 */
function updateFsStatus() {
  const el = document.getElementById('fsStatus');
  if (!el) return;
  if (fsReady && dirHandle) {
    el.textContent = '✅ 文件夹已连接';
    el.style.color = '#34D399';
  } else {
    el.textContent = '⚠️ 未连接文件夹';
    el.style.color = '#FBBF24';
  }
}

// ============================================
// 数据层
// ============================================

async function initData() {
  // 1) 先尝试文件系统
  if (fsReady && dirHandle) {
    const data = await readWorksJson();
    if (Array.isArray(data) && data.length > 0) {
      groupByCategory(data);
      return;
    }
  }

  // 2) 尝试 localStorage（旧数据迁移）
  const stored = localStorage.getItem('my_site_works');
  if (stored) {
    try {
      const data = JSON.parse(stored);
      if (Array.isArray(data) && data.length > 0) {
        groupByCategory(data);
        return;
      }
    } catch (e) { }
  }

  // 3) Fallback：HTTP fetch（GitHub Pages / Live Server）
  try {
    const resp = await fetch('data/works.json');
    const data = await resp.json();
    groupByCategory(Array.isArray(data) ? data : []);
  } catch (e) {
    groupByCategory([]);
  }
}

function groupByCategory(data) {
  cachedItems = { video: [], audio: [], image: [] };
  for (const w of data) {
    if (!cachedItems[w.category]) cachedItems[w.category] = [];
    cachedItems[w.category].push(w);
  }
}

function getAllWorks() {
  const result = [];
  for (const cat of ['video', 'audio', 'image']) {
    for (const w of (cachedItems[cat] || [])) {
      result.push(w);
    }
  }
  return result;
}

/** 持久化到文件系统（优先）或 localStorage */
async function saveAllWorks() {
  const all = getAllWorks();
  if (fsReady && dirHandle) {
    try {
      await writeWorksJson(all);
      return;
    } catch (e) {
      console.warn('写入文件系统失败，回退到 localStorage:', e);
    }
  }
  // 回退 localStorage
  try {
    localStorage.setItem('my_site_works', JSON.stringify(all));
  } catch (e) { }
}

// ============================================
// 管理员：本地密码校验
// ============================================
let adminLoggedIn = false;

function verifyPassword(pw) {
  return pw === ADMIN_PASSWORD;
}

// ============================================
// 页面入口
// ============================================
document.addEventListener('DOMContentLoaded', async () => {

  // ===== 移动端导航 =====
  const navToggle = document.querySelector('.nav-toggle');
  const navLinks = document.querySelector('.nav-links');
  if (navToggle && navLinks) {
    navToggle.addEventListener('click', () => navLinks.classList.toggle('open'));
    navLinks.querySelectorAll('a').forEach(a => a.addEventListener('click', () => navLinks.classList.remove('open')));
    document.addEventListener('click', e => {
      if (!navToggle.contains(e.target) && !navLinks.contains(e.target)) navLinks.classList.remove('open');
    });
  }

  // ===== 作品集标签切换 =====
  document.querySelectorAll('.tab-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const target = btn.dataset.tab;
      document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      document.querySelectorAll('.portfolio-grid').forEach(p => {
        p.classList.remove('active');
        if (p.dataset.panel === target) p.classList.add('active');
      });
    });
  });

  // ===== 灯箱 =====
  const lightbox = document.getElementById('lightbox');
  const lightboxMedia = document.getElementById('lightbox-media');
  const lightboxCaption = document.getElementById('lightbox-caption');
  const lightboxClose = document.querySelector('.lightbox-close');

  document.addEventListener('click', e => {
    const trigger = e.target.closest('[data-lightbox]');
    if (!trigger) return;
    e.preventDefault();
    const t = trigger.dataset.lightbox;
    const src = trigger.dataset.src;
    const cap = trigger.dataset.caption || '';
    lightboxMedia.innerHTML = t === 'image'
      ? `<img src="${src}" alt="${escapeHtml(cap)}">`
      : `<video src="${src}" controls autoplay></video>`;
    lightboxCaption.textContent = cap;
    lightbox.classList.add('open');
    document.body.style.overflow = 'hidden';
  });

  function closeLightbox() {
    lightbox.classList.remove('open');
    document.body.style.overflow = '';
    setTimeout(() => { lightboxMedia.innerHTML = ''; lightboxCaption.textContent = ''; }, 300);
  }
  if (lightboxClose) lightboxClose.addEventListener('click', closeLightbox);
  if (lightbox) lightbox.addEventListener('click', e => { if (e.target === lightbox) closeLightbox(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && lightbox.classList.contains('open')) closeLightbox(); });

  // ===== 滚动导航阴影 =====
  const navbar = document.querySelector('.navbar');
  if (navbar) window.addEventListener('scroll', () => {
    navbar.style.boxShadow = window.scrollY > 10 ? '0 1px 8px rgba(0,0,0,0.5)' : '';
  });

  // ===== 自动伸缩文本框 =====
  document.querySelectorAll('.modal-textarea').forEach(autoResizeTextarea);

  // ===== 初始化文件系统 → 加载数据 → 渲染 =====
  await initFileSystem();
  await initData();
  renderSavedItems();
  initFeatured();
  initAdmin();
});

// ============================================
// 剪贴板复制
// ============================================
function copyToClipboard(text, el) {
  const doIt = () => {
    const span = el.querySelector('span:last-child');
    if (!span) return;
    const orig = span.textContent;
    span.textContent = '\u2705 ' + (el.dataset.tip || '已复制');
    el.classList.add('copied');
    setTimeout(() => { span.textContent = orig; el.classList.remove('copied'); }, 1800);
  };
  navigator.clipboard.writeText(text).then(doIt).catch(() => {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.cssText = 'position:fixed;opacity:0';
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    document.body.removeChild(ta);
    doIt();
  });
}

// ============================================
// 自动伸缩文本框
// ============================================
function autoResizeTextarea(el) {
  if (!el) return;
  el.style.height = 'auto';
  el.style.height = el.scrollHeight + 'px';
  el.addEventListener('input', () => {
    el.style.height = 'auto';
    el.style.height = el.scrollHeight + 'px';
  }, { once: false });
}

// ============================================
// 首页精选作品
// ============================================
let featuredCurrentCat = 'video';

function initFeatured() {
  const grid = document.getElementById('featuredGrid');
  if (!grid) return;

  document.querySelectorAll('.featured-tab').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.featured-tab').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      featuredCurrentCat = btn.dataset.cat;
      renderFeatured();
    });
  });

  renderFeatured();
}

function renderFeatured() {
  const grid = document.getElementById('featuredGrid');
  if (!grid) return;

  const works = (cachedItems[featuredCurrentCat] || []).slice(0, 3);

  if (works.length === 0) {
    grid.innerHTML = Array.from({ length: 3 }, () =>
      '<div class="featured-card empty">' +
        '<div class="card-media"><span class="media-placeholder">📭</span></div>' +
        '<div class="card-body">' +
          '<span class="card-tag ' + featuredCurrentCat + '">' +
            { video: '视频', audio: '音频', image: '图片' }[featuredCurrentCat] +
          '</span>' +
          '<h3 class="card-title">暂无作品</h3>' +
          '<p class="card-desc">上传作品后将在此展示</p>' +
        '</div>' +
      '</div>'
    ).join('');
    return;
  }

  const cards = [];
  for (const w of works) {
    const coverUrl = w.cover_url || '';
    const tagName = { video: '视频', audio: '音频', image: '图片' }[w.category] || w.category;
    const desc = w.description || '';
    cards.push(
      '<a href="portfolio.html" class="featured-card">' +
        '<div class="card-media">' +
          (coverUrl
            ? '<img src="' + coverUrl + '" alt="' + escapeHtml(w.title) + '">'
            : '<span class="media-placeholder">' + ({ video: '🎬', audio: '🎵', image: '🖼️' }[w.category] || '📁') + '</span>') +
        '</div>' +
        '<div class="card-body">' +
          '<span class="card-tag ' + w.category + '">' + tagName + '</span>' +
          '<h3 class="card-title">' + escapeHtml(w.title) + '</h3>' +
          '<p class="card-desc">' + escapeHtml(desc) + '</p>' +
        '</div>' +
      '</a>'
    );
  }

  while (cards.length < 3) {
    cards.push(
      '<div class="featured-card empty">' +
        '<div class="card-media"><span class="media-placeholder">📭</span></div>' +
        '<div class="card-body">' +
          '<span class="card-tag ' + featuredCurrentCat + '">' +
            { video: '视频', audio: '音频', image: '图片' }[featuredCurrentCat] +
          '</span>' +
          '<h3 class="card-title">暂无作品</h3>' +
          '<p class="card-desc">上传作品后将在此展示</p>' +
        '</div>' +
      '</div>'
    );
  }

  grid.innerHTML = cards.join('');
}

// ============================================
// 管理功能：入口 + 面板
// ============================================
function initAdmin() {
  const adminEntry = document.getElementById('adminEntry');
  if (!adminEntry) return;

  const pwModal = document.getElementById('passwordModal');
  const pwInput = document.getElementById('passwordInput');
  const pwError = document.getElementById('passwordError');

  adminEntry.addEventListener('click', () => {
    pwInput.value = '';
    pwError.style.display = 'none';
    pwModal.classList.add('open');
    setTimeout(() => pwInput.focus(), 100);
  });

  const verify = () => {
    if (verifyPassword(pwInput.value)) {
      adminLoggedIn = true;
      pwModal.classList.remove('open');
      pwError.style.display = 'none';
      openAdminPanel();
    } else {
      pwError.style.display = 'block';
      pwInput.value = '';
      pwInput.focus();
      pwError.style.animation = 'none';
      requestAnimationFrame(() => pwError.style.animation = 'shake 0.4s ease');
    }
  };
  document.getElementById('passwordConfirm').addEventListener('click', verify);
  document.getElementById('passwordCancel').addEventListener('click', () => {
    pwModal.classList.remove('open');
    pwError.style.display = 'none';
  });
  pwInput.addEventListener('keydown', e => {
    if (e.key === 'Enter') verify();
    if (e.key === 'Escape') { pwModal.classList.remove('open'); pwError.style.display = 'none'; }
  });
  pwModal.addEventListener('click', e => {
    if (e.target === pwModal) { pwModal.classList.remove('open'); pwError.style.display = 'none'; }
  });

  document.getElementById('adminClose').addEventListener('click', closeAdminPanel);
  const panel = document.getElementById('adminPanel');
  panel.addEventListener('click', e => { if (e.target === panel) closeAdminPanel(); });

  // 文件夹选择按钮
  const fsBtn = document.getElementById('fsSelectBtn');
  if (fsBtn) {
    fsBtn.addEventListener('click', async () => {
      fsBtn.disabled = true;
      fsBtn.textContent = '连接中...';
      const ok = await selectFolder();
      if (ok) {
        // 重新从文件系统加载数据
        await initData();
        renderSavedItems();
        renderFeatured();
        renderPanelList();
      }
      fsBtn.disabled = false;
      fsBtn.textContent = '选择文件夹';
    });
  }
}

function openAdminPanel() {
  const panel = document.getElementById('adminPanel');
  panel.classList.add('open');
  document.body.style.overflow = 'hidden';
  updateFsStatus();
  initPanelTabs();
  initPanelForm();
  switchPanelTab('video');
  hidePanelForm();
  autoResizeTextarea(document.getElementById('adminDesc'));
}

function closeAdminPanel() {
  const panel = document.getElementById('adminPanel');
  panel.classList.remove('open');
  document.body.style.overflow = '';
  adminLoggedIn = false;
}

// ============================================
// 面板标签管理
// ============================================
let panelCurrentCat = 'video';

function initPanelTabs() {
  document.querySelectorAll('.admin-tab').forEach(tab => {
    tab.addEventListener('click', () => {
      document.querySelectorAll('.admin-tab').forEach(t => t.classList.remove('active'));
      tab.classList.add('active');
      switchPanelTab(tab.dataset.cat);
    });
  });
}

function switchPanelTab(cat) {
  panelCurrentCat = cat;
  renderPanelList();
  const hint = document.getElementById('adminMediaHint');
  const text = document.getElementById('adminMediaText');
  const input = document.getElementById('adminMediaInput');
  const coverZone = document.getElementById('adminCoverZone');
  const titleInput = document.getElementById('adminTitle');
  if (cat === 'audio') {
    hint.textContent = 'MP3 / WAV / FLAC';
    text.textContent = '拖拽或点击选择音频文件';
    input.accept = 'audio/mpeg,audio/wav,audio/flac';
    coverZone.style.display = '';
    titleInput.placeholder = '作品标题';
  } else if (cat === 'image') {
    hint.textContent = 'PNG / JPG / WebP';
    text.textContent = '拖拽或点击选择图片文件';
    input.accept = 'image/png,image/jpeg,image/webp';
    coverZone.style.display = 'none';
    titleInput.placeholder = '作品标题（可留空）';
  } else {
    hint.textContent = 'MP4 / WebM / MOV（建议 < 50MB）';
    text.textContent = '拖拽或点击选择视频文件';
    input.accept = 'video/mp4,video/webm,video/quicktime';
    coverZone.style.display = '';
    titleInput.placeholder = '作品标题';
  }
}

// ============================================
// 渲染作品列表（管理面板）
// ============================================
function renderPanelList() {
  const list = document.getElementById('adminList');
  const works = cachedItems[panelCurrentCat] || [];

  if (works.length === 0) {
    list.innerHTML = '<div class="admin-list-empty">暂无作品</div>';
    return;
  }

  list.innerHTML = works.map(w => {
    const cover = w.cover_url || '';
    const hasCover = !!cover;
    return `
    <div class="admin-work-item" draggable="true" data-id="${w.id}">
      <span class="drag-handle" title="拖拽排序">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" opacity="0.4"><circle cx="9" cy="5" r="2"/><circle cx="15" cy="5" r="2"/><circle cx="9" cy="12" r="2"/><circle cx="15" cy="12" r="2"/><circle cx="9" cy="19" r="2"/><circle cx="15" cy="19" r="2"/></svg>
      </span>
      <div class="admin-work-thumb">
        ${hasCover ? `<img src="${cover}" alt="">` : (panelCurrentCat === 'video' ? '🎬' : panelCurrentCat === 'audio' ? '🎵' : '📷')}
      </div>
      <div class="admin-work-info">
        <h4>${escapeHtml(w.title)}</h4>
        <span>${w.description ? escapeHtml(w.description) : '无简介'} &middot; ${formatDate(w.created_at)}</span>
      </div>
      <div class="admin-work-actions">
        <button class="admin-action-btn" data-action="edit" data-id="${w.id}" title="编辑">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/>
            <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/>
          </svg>
        </button>
        <button class="admin-action-btn danger" data-action="delete" data-id="${w.id}" title="删除">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
            <polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/>
          </svg>
        </button>
      </div>
    </div>`;
  }).join('');

  list.querySelectorAll('[data-action]').forEach(btn => {
    btn.addEventListener('click', () => {
      const action = btn.dataset.action;
      const id = btn.dataset.id;
      if (action === 'edit') startEdit(id);
      if (action === 'delete') handleDelete(id);
    });
  });

  initDragSort(list);
}

// ============================================
// 拖拽排序
// ============================================
let dragSrcId = null;

function initDragSort(list) {
  list.querySelectorAll('.admin-work-item').forEach(item => {
    item.addEventListener('dragstart', e => {
      dragSrcId = item.dataset.id;
      item.classList.add('dragging');
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', dragSrcId);
    });

    item.addEventListener('dragend', () => {
      item.classList.remove('dragging');
      list.querySelectorAll('.admin-work-item').forEach(el => el.classList.remove('drag-over'));
      dragSrcId = null;
    });

    item.addEventListener('dragover', e => {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      if (item.dataset.id === dragSrcId) return;
      item.classList.add('drag-over');
    });

    item.addEventListener('dragleave', () => {
      item.classList.remove('drag-over');
    });

    item.addEventListener('drop', e => {
      e.preventDefault();
      item.classList.remove('drag-over');
      const targetId = item.dataset.id;
      if (!dragSrcId || dragSrcId === targetId) return;

      const works = cachedItems[panelCurrentCat];
      const fromIdx = works.findIndex(w => w.id === dragSrcId);
      const toIdx = works.findIndex(w => w.id === targetId);
      if (fromIdx === -1 || toIdx === -1) return;

      const [moved] = works.splice(fromIdx, 1);
      works.splice(toIdx, 0, moved);
      persistOrder();
    });
  });
}

async function persistOrder() {
  const works = cachedItems[panelCurrentCat];
  for (let i = 0; i < works.length; i++) {
    works[i].order = works.length - i;
  }
  await saveAllWorks();
  renderSavedItems();
  renderFeatured();
  renderPanelList();
}

// ============================================
// 表单逻辑
// ============================================
let panelEditingId = null;
let panelCoverBlob = null;
let panelMediaBlob = null;

function initPanelForm() {
  document.getElementById('adminAddBtn').addEventListener('click', () => {
    panelEditingId = null;
    document.getElementById('adminFormTitle').textContent = '上传作品';
    showPanelForm();
    resetPanelForm();
  });

  document.getElementById('adminFormCancel').addEventListener('click', hidePanelForm);
  document.getElementById('adminFormSave').addEventListener('click', handleSave);

  setupDropZone(
    document.getElementById('adminCoverZone'),
    document.getElementById('adminCoverInput'),
    file => {
      if (!file.type.startsWith('image/')) { alert('请选择图片文件'); return; }
      panelCoverBlob = file;
      const badge = document.getElementById('adminCoverBadge');
      badge.style.display = 'flex';
      document.getElementById('adminCoverName').textContent = file.name + ' (' + formatSize(file.size) + ')';
      document.getElementById('adminCoverZone').classList.add('has-file');
    }
  );

  setupDropZone(
    document.getElementById('adminMediaZone'),
    document.getElementById('adminMediaInput'),
    file => {
      if (!validateMediaType(file, panelCurrentCat)) return;
      panelMediaBlob = file;
      const badge = document.getElementById('adminMediaBadge');
      badge.style.display = 'flex';
      document.getElementById('adminMediaName').textContent = file.name + ' (' + formatSize(file.size) + ')';
      document.getElementById('adminMediaZone').classList.add('has-file');

      if (panelCurrentCat === 'image') {
        panelCoverBlob = file;
        const coverBadge = document.getElementById('adminCoverBadge');
        coverBadge.style.display = 'flex';
        document.getElementById('adminCoverName').textContent = file.name + ' (' + formatSize(file.size) + ')';
        document.getElementById('adminCoverZone').classList.add('has-file');
      }
    }
  );
}

function showPanelForm() {
  document.getElementById('adminList').style.display = 'none';
  document.getElementById('adminFooter').style.display = 'none';
  var form = document.getElementById('adminFormSection');
  form.style.display = '';
  form.style.flex = '1';
  form.style.maxHeight = 'none';
}

function hidePanelForm() {
  document.getElementById('adminList').style.display = '';
  document.getElementById('adminFooter').style.display = '';
  var form = document.getElementById('adminFormSection');
  form.style.display = 'none';
  form.style.flex = '0 0 auto';
  form.style.maxHeight = '';
  resetPanelForm();
}

function resetPanelForm() {
  document.getElementById('adminTitle').value = '';
  document.getElementById('adminDesc').value = '';
  document.getElementById('adminTitle').style.borderColor = '';
  document.getElementById('adminCoverInput').value = '';
  document.getElementById('adminMediaInput').value = '';
  document.getElementById('adminCoverZone').classList.remove('has-file');
  document.getElementById('adminMediaZone').classList.remove('has-file');
  document.getElementById('adminCoverBadge').style.display = 'none';
  document.getElementById('adminMediaBadge').style.display = 'none';
  panelCoverBlob = null;
  panelMediaBlob = null;
  autoResizeTextarea(document.getElementById('adminDesc'));
}

// ============================================
// 编辑
// ============================================
function startEdit(id) {
  const w = (cachedItems[panelCurrentCat] || []).find(w => w.id === id);
  if (!w) return;

  panelEditingId = id;
  document.getElementById('adminFormTitle').textContent = '编辑作品';
  document.getElementById('adminTitle').value = w.title;
  document.getElementById('adminDesc').value = w.description || '';
  autoResizeTextarea(document.getElementById('adminDesc'));

  panelCoverBlob = null;
  panelMediaBlob = null;

  const coverBadge = document.getElementById('adminCoverBadge');
  const coverZone = document.getElementById('adminCoverZone');
  if (panelCurrentCat === 'image') {
    coverZone.style.display = 'none';
    coverBadge.style.display = 'none';
    document.getElementById('adminTitle').placeholder = '作品标题（可留空）';
  } else if (w.cover_url) {
    coverBadge.style.display = 'flex';
    document.getElementById('adminCoverName').textContent = '已有封面（可更换）';
    coverZone.classList.add('has-file');
  } else {
    coverBadge.style.display = 'none';
    coverZone.classList.remove('has-file');
  }

  const mediaBadge = document.getElementById('adminMediaBadge');
  const mediaZone = document.getElementById('adminMediaZone');
  if (w.media_url) {
    mediaBadge.style.display = 'flex';
    document.getElementById('adminMediaName').textContent = '已有媒体文件（可更换）';
    mediaZone.classList.add('has-file');
  } else {
    mediaBadge.style.display = 'none';
    mediaZone.classList.remove('has-file');
  }

  showPanelForm();
}

// ============================================
// 保存（上传/编辑）→ 写入文件系统
// ============================================
async function handleSave() {
  if (!fsReady || !dirHandle) {
    alert('⚠️ 请先在面板顶部点击「选择文件夹」\n选择项目根目录（my-site 文件夹）');
    const fsBtn = document.getElementById('fsSelectBtn');
    if (fsBtn) fsBtn.style.outline = '2px solid #F87171';
    setTimeout(() => { if (fsBtn) fsBtn.style.outline = ''; }, 2000);
    return;
  }

  const titleInput = document.getElementById('adminTitle');
  let title = titleInput.value.trim();
  if (!title && panelCurrentCat !== 'image') {
    titleInput.focus();
    titleInput.style.borderColor = '#EF4444';
    setTimeout(() => titleInput.style.borderColor = '', 2000);
    return;
  }
  if (!panelMediaBlob && !panelEditingId) {
    alert('请选择媒体文件');
    return;
  }

  if (panelCurrentCat === 'image' && !panelCoverBlob && panelMediaBlob) {
    panelCoverBlob = panelMediaBlob;
  }

  const id = panelEditingId || ('local-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6));
  const shortId = id.slice(-8);
  const existing = panelEditingId ? (cachedItems[panelCurrentCat].find(w => w.id === panelEditingId)) : null;

  // 保存文件到 works/ 目录
  let coverUrl = existing?.cover_url || '';
  let mediaUrl = existing?.media_url || '';

  try {
    if (panelCoverBlob) {
      const ext = getExt(panelCoverBlob.name) || extFromMime(panelCoverBlob.type);
      const filename = panelCurrentCat + '-' + shortId + '-cover' + ext;
      coverUrl = await saveToWorks(filename, panelCoverBlob);
    }
    if (panelMediaBlob) {
      const ext = getExt(panelMediaBlob.name) || extFromMime(panelMediaBlob.type);
      const filename = panelCurrentCat + '-' + shortId + '-media' + ext;
      mediaUrl = await saveToWorks(filename, panelMediaBlob);
    }
  } catch (e) {
    alert('文件保存失败: ' + e.message);
    return;
  }

  const item = {
    id,
    title,
    description: document.getElementById('adminDesc').value.trim(),
    category: panelCurrentCat,
    cover_url: coverUrl,
    media_url: mediaUrl,
    created_at: existing?.created_at || new Date().toISOString(),
    order: existing?.order ?? Date.now()
  };

  // 写入缓存
  const works = cachedItems[panelCurrentCat];
  const idx = works.findIndex(w => w.id === id);
  if (idx !== -1) {
    works[idx] = item;
  } else {
    works.unshift(item);
  }

  // 持久化到文件系统
  await saveAllWorks();

  renderSavedItems();
  renderFeatured();
  renderPanelList();
  hidePanelForm();
}

// ============================================
// 删除
// ============================================
function handleDelete(id) {
  if (!confirm('确定要删除这个作品吗？\n将从列表移除（works/ 下的文件不会自动删除）。')) return;

  for (const cat of ['video', 'audio', 'image']) {
    const works = cachedItems[cat];
    const idx = works.findIndex(w => w.id === id);
    if (idx !== -1) { works.splice(idx, 1); break; }
  }

  saveAllWorks();
  renderSavedItems();
  renderFeatured();
  renderPanelList();
}

// ============================================
// 渲染已保存作品到前台
// ============================================
function renderSavedItems() {
  document.querySelectorAll('.portfolio-card').forEach(c => c.remove());

  for (const cat of ['video', 'audio', 'image']) {
    const grid = document.querySelector(`.portfolio-grid[data-panel="${cat}"]`);
    if (!grid) continue;
    const works = cachedItems[cat] || [];

    if (works.length === 0) {
      grid.innerHTML = '<div style="grid-column:1/-1;padding:80px 0;text-align:center;color:var(--text-lighter);font-size:0.95rem;">暂无作品</div>';
      continue;
    }

    const placeholder = grid.querySelector('div');
    if (placeholder && placeholder.style.gridColumn === '1/-1') {
      grid.innerHTML = '';
    }

    for (const w of works) {
      const card = createPortfolioCard(w, cat);
      grid.appendChild(card);
    }
  }
}

// ============================================
// 创建前台作品卡片
// ============================================
function createPortfolioCard(item, category) {
  const div = document.createElement('div');
  div.className = 'portfolio-card' + (category === 'audio' ? ' audio-card' : '');
  div.dataset.id = item.id;

  const coverUrl = item.cover_url || '';
  const mediaUrl = item.media_url || '';

  let thumbContent;
  if (coverUrl) {
    const img = `<img src="${coverUrl}" alt="${escapeHtml(item.title)}">`;
    thumbContent = category === 'video' ? img + '<div class="play-overlay"><div class="play-icon">▶</div></div>' : img;
  } else {
    const emoji = category === 'video' ? '🎬' : category === 'audio' ? '🎵' : '📷';
    thumbContent = `<span class="thumb-placeholder"${category === 'audio' ? ' style="color:#fff;opacity:0.8;"' : ''}>${emoji}</span>`;
  }

  const descHtml = item.description ? `<p class="card-meta">${escapeHtml(item.description)}</p>` : '';
  let audioHtml = '';
  if (category === 'audio' && mediaUrl) {
    audioHtml = `<div class="audio-controls"><audio controls src="${mediaUrl}"></audio></div>`;
  }

  if ((category === 'image' || category === 'video') && mediaUrl) {
    div.dataset.lightbox = category;
    div.dataset.src = mediaUrl;
    div.dataset.caption = item.title;
  }

  div.innerHTML = `<div class="card-thumb">${thumbContent}</div><div class="card-info"><h3 class="card-title">${escapeHtml(item.title)}</h3>${descHtml}</div>${audioHtml}`;
  return div;
}

// ============================================
// 拖拽区
// ============================================
function setupDropZone(zone, input, onFile) {
  input.addEventListener('change', () => { if (input.files?.[0]) onFile(input.files[0]); });
  ['dragenter', 'dragover', 'dragleave', 'drop'].forEach(evt => {
    zone.addEventListener(evt, e => { e.preventDefault(); e.stopPropagation(); });
  });
  zone.addEventListener('dragenter', () => zone.classList.add('drag-over'));
  zone.addEventListener('dragover', () => zone.classList.add('drag-over'));
  zone.addEventListener('dragleave', () => zone.classList.remove('drag-over'));
  zone.addEventListener('drop', e => {
    zone.classList.remove('drag-over');
    if (e.dataTransfer.files?.[0]) onFile(e.dataTransfer.files[0]);
  });
}

// ============================================
// 验证媒体文件类型
// ============================================
function validateMediaType(file, category) {
  const map = {
    video: ['video/mp4', 'video/webm', 'video/quicktime'],
    audio: ['audio/mpeg', 'audio/wav', 'audio/flac', 'audio/mp3', 'audio/mp4', 'audio/ogg'],
    image: ['image/png', 'image/jpeg', 'image/webp']
  };
  const allowed = map[category] || [];
  if (!allowed.includes(file.type) && file.type !== '') {
    alert('该分类不支持 ' + (file.type || '未知') + ' 格式文件');
    return false;
  }
  return true;
}

// ============================================
// 工具函数
// ============================================
function escapeHtml(s) {
  const d = document.createElement('div');
  d.textContent = s;
  return d.innerHTML;
}

function formatDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

function formatSize(bytes) {
  if (!bytes) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let i = 0;
  let size = bytes;
  while (size >= 1024 && i < units.length - 1) { size /= 1024; i++; }
  return size.toFixed(i === 0 ? 0 : 1) + ' ' + units[i];
}
