/* 明信片通讯录 · 界面与交互 */

import {
  loadContacts, persistContacts, serialize, parseImport, newId, storageMode,
} from './store.js';
import {
  normalize, compareContacts, searchContacts, filterByTags,
  groupByLetter, tagStats, formatPhone, avatarChar,
} from './contacts.js';

const VERSION = 'v1.3.1';  // 与 sw.js 顶部的 VERSION 保持一致

const IS_IOS = /iphone|ipad|ipod/i.test(navigator.userAgent)
  || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

const ICON = {
  phone: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1 1 .4 1.9.7 2.8a2 2 0 0 1-.5 2.1L8.1 9.9a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.5 2.8.6a2 2 0 0 1 1.7 2.1z"/></svg>',
  copy: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="12" height="12" rx="2.5"/><path d="M6 15H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v1"/></svg>',
  chevron: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" opacity=".3"><path d="M9 5l7 7-7 7"/></svg>',
  close: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M6 6l12 12M18 6L6 18"/></svg>',
};

const $ = (sel) => document.querySelector(sel);

const el = {
  hero: $('.hero'),
  heroMeta: $('#hero-meta'),
  toolbar: $('#toolbar'),
  q: $('#q'),
  qClear: $('#q-clear'),
  tagbar: $('#tagbar'),
  list: $('#list'),
  empty: $('#empty'),
  emptyTitle: $('#empty-title'),
  emptyDesc: $('#empty-desc'),
  index: $('#index'),
  fab: $('#fab'),
  menu: $('#btn-menu'),
  sheet: $('#sheet'),
  sheetTitle: $('#sheet-title'),
  sheetBody: $('#sheet-body'),
  sheetLeft: $('.link-btn[data-act="left"]'),
  sheetRight: $('.link-btn[data-act="right"]'),
  toast: $('#toast'),
  hintbar: $('#hintbar'),
  importFile: $('#import-file'),
};

const state = {
  all: [],
  query: '',
  tags: new Set(),
  collapsed: new Set(),
};

/** 折叠状态存在 localStorage：它属于界面偏好，不参与联系人数据的导入导出。 */
const COLLAPSE_KEY = 'postcard-book:collapsed';

function readCollapsed() {
  try {
    const raw = localStorage.getItem(COLLAPSE_KEY);
    const arr = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(arr) ? arr.filter((x) => typeof x === 'string') : []);
  } catch {
    return new Set();
  }
}

function writeCollapsed() {
  try {
    localStorage.setItem(COLLAPSE_KEY, JSON.stringify([...state.collapsed]));
  } catch {
    /* 隐私模式下写入失败，忽略即可：折叠仍在本次会话内生效 */
  }
}

/* 界面偏好：与联系人数据分开存放，不参与导入导出 */
const PREFS_KEY = 'postcard-book:prefs';
const prefs = { theme: 'auto', autoExpand: true };

const darkQuery = window.matchMedia('(prefers-color-scheme: dark)');

function readPrefs() {
  try {
    const saved = JSON.parse(localStorage.getItem(PREFS_KEY) || '{}');
    if (saved.theme === 'light' || saved.theme === 'dark' || saved.theme === 'auto') prefs.theme = saved.theme;
    if (typeof saved.autoExpand === 'boolean') prefs.autoExpand = saved.autoExpand;
  } catch {
    /* 配置损坏时保留默认值 */
  }
}

function writePrefs() {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    /* 写入失败时偏好仅在本次会话生效 */
  }
}

/** 把 theme 设置落到 DOM。auto 跟随系统，light/dark 显式覆盖。 */
function applyTheme() {
  const dark = prefs.theme === 'dark' || (prefs.theme === 'auto' && darkQuery.matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  const meta = document.getElementById('meta-theme');
  if (meta) meta.setAttribute('content', dark ? '#000000' : '#F2F2F7');
}

// 仅当外观为「自动」时跟随系统切换；手动选定后不被系统偏好覆盖
darkQuery.addEventListener('change', () => {
  if (prefs.theme === 'auto') applyTheme();
});

const sheetState = { mode: null, id: null, tags: [], hideTimer: 0 };
let toolbarHeight = 0;
let toastTimer = 0;
let rafPending = 0;
let scrollLockY = 0;
let deferredInstall = null;

/* ------------------------------------------------------------------ 工具 */

const esc = (value) => String(value ?? '').replace(/[&<>"']/g, (ch) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]
));

function toast(message, duration = 1800) {
  el.toast.textContent = message;
  el.toast.classList.add('is-on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.toast.classList.remove('is-on'), duration);
}

async function copyText(text, successMessage) {
  if (!text) return;
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
    } else {
      const area = document.createElement('textarea');
      area.value = text;
      area.style.cssText = 'position:fixed;opacity:0;top:0;left:0';
      document.body.appendChild(area);
      area.select();
      document.execCommand('copy');
      area.remove();
    }
    toast(successMessage || '已复制');
  } catch {
    toast('复制失败，请长按手动选择');
  }
}

function dialog({ title, text, actions }) {
  return new Promise((resolve) => {
    const layer = document.createElement('div');
    layer.className = 'dialog-layer';
    layer.innerHTML = '<div class="dialog" role="alertdialog" aria-modal="true">'
      + '<div class="dialog__body">'
      + `<p class="dialog__title">${esc(title)}</p>`
      + (text ? `<p class="dialog__text">${esc(text)}</p>` : '')
      + '</div><div class="dialog__actions"></div></div>';

    const box = layer.querySelector('.dialog__actions');
    for (const action of actions) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'dialog__btn'
        + (action.style === 'strong' ? ' dialog__btn--strong' : '')
        + (action.style === 'danger' ? ' dialog__btn--danger' : '');
      btn.textContent = action.label;
      btn.addEventListener('click', () => finish(action.value));
      box.appendChild(btn);
    }

    function finish(value) {
      layer.classList.remove('is-open');
      setTimeout(() => layer.remove(), 220);
      resolve(value);
    }

    document.body.appendChild(layer);
    requestAnimationFrame(() => layer.classList.add('is-open'));
  });
}

/* ------------------------------------------------------------------ 渲染 */

function visibleContacts() {
  let list = filterByTags(state.all, [...state.tags]);
  const query = state.query.trim();
  if (query) return searchContacts(list, query);
  return list.slice().sort(compareContacts);
}

function cardHTML(contact) {
  const tags = contact.tags.length
    ? `<div class="card__tags">${contact.tags.map((tag) => `<span class="tag">${esc(tag)}</span>`).join('')}</div>`
    : '';

  const phone = contact.phone
    ? `<p class="card__phone">${ICON.phone}<span>${esc(formatPhone(contact.phone))}</span></p>`
    : '';

  const address = (contact.zip || contact.address)
    ? '<p class="card__addr">'
      + (contact.zip ? `<span class="card__zip">${esc(contact.zip)}</span>` : '')
      + (contact.address ? `<span>${esc(contact.address)}</span>` : '')
      + '</p>'
    : '';

  const note = contact.note ? `<p class="card__note">${esc(contact.note)}</p>` : '';

  return `<div class="card" role="button" tabindex="0" data-id="${esc(contact.id)}">`
    + `<div class="card__head"><h3 class="card__name">${esc(contact.name)}</h3>${tags}</div>`
    + phone + address + note
    + '</div>';
}

function render() {
  const list = visibleContacts();
  const query = state.query.trim();
  const filtered = Boolean(query) || state.tags.size > 0;

  if (filtered) {
    el.list.innerHTML = `<section class="group"><div class="group__cards">${list.map(cardHTML).join('')}</div></section>`;
  } else {
    el.list.innerHTML = groupByLetter(list)
      .map(([letter, items]) => {
        const collapsed = state.collapsed.has(letter);
        return `<section class="group${collapsed ? ' is-collapsed' : ''}" data-group="${esc(letter)}">`
          + `<h2 class="group__head" data-sec="${esc(letter)}" role="button" tabindex="0"`
          + ` aria-expanded="${collapsed ? 'false' : 'true'}" aria-label="${esc(letter)} 分组，${items.length} 位联系人">`
          + `<span class="group__letter">${esc(letter)}</span>`
          + `<span class="group__count">${items.length}</span>`
          + `<svg class="group__chev" viewBox="0 0 24 24" aria-hidden="true">`
          + '<path d="M9 5l7 7-7 7" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>'
          + '</svg>'
          + '</h2>'
          + `<div class="group__cards">${items.map(cardHTML).join('')}</div>`
          + '</section>';
      })
      .join('');
  }

  // 空状态
  const isEmpty = list.length === 0;
  el.empty.hidden = !isEmpty;
  el.list.hidden = isEmpty;
  if (isEmpty) {
    const noData = state.all.length === 0;
    el.emptyTitle.textContent = noData ? '还没有联系人' : '没有匹配的联系人';
    el.emptyDesc.textContent = noData
      ? '点击右下角的加号，记下第一张明信片的地址。'
      : '换个关键词试试，或清除筛选条件。';
  }

  renderIndex(filtered ? [] : groupByLetter(list).map(([letter]) => letter));
  renderHeroMeta(list.length, state.all.length, filtered);
}

function renderHeroMeta(shown, total, filtered) {
  if (!total) {
    el.heroMeta.textContent = '';
    return;
  }
  el.heroMeta.textContent = filtered
    ? `${shown} / ${total} 位联系人`
    : `共 ${total} 位联系人`;
}

function renderIndex(letters) {
  if (letters.length < 2) {
    el.index.hidden = true;
    el.index.innerHTML = '';
    return;
  }
  el.index.innerHTML = letters
    .map((letter) => `<span class="index__item" data-letter="${esc(letter)}">${esc(letter)}</span>`)
    .join('');
  el.index.hidden = false;
}

function renderTagbar() {
  const stats = tagStats(state.all);
  if (!stats.length) {
    el.tagbar.hidden = true;
    el.tagbar.innerHTML = '';
    return;
  }
  el.tagbar.hidden = false;
  el.tagbar.innerHTML = stats
    .map(({ tag, count }) => `<button type="button" class="chip${state.tags.has(tag) ? ' is-on' : ''}" data-tag="${esc(tag)}">`
      + `${esc(tag)}<span class="chip__count">${count}</span></button>`)
    .join('');
}

function scheduleRender() {
  if (rafPending) return;
  rafPending = requestAnimationFrame(() => {
    rafPending = 0;
    render();
  });
}

/* ------------------------------------------------------------------ 弹层 */

function lockScroll() {
  scrollLockY = window.scrollY;
  document.body.style.position = 'fixed';
  document.body.style.top = `-${scrollLockY}px`;
  document.body.style.width = '100%';
}

function unlockScroll() {
  document.body.style.position = '';
  document.body.style.top = '';
  document.body.style.width = '';
  window.scrollTo(0, scrollLockY);
}

function openSheet(mode, id) {
  clearTimeout(sheetState.hideTimer);
  sheetState.mode = mode;
  sheetState.id = id || null;
  sheetState.tags = [];

  if (el.sheet.hidden) {
    lockScroll();
    el.sheet.hidden = false;
  }
  paintSheet();
  requestAnimationFrame(() => el.sheet.classList.add('is-open'));
}

function closeSheet() {
  if (el.sheet.hidden) return;
  el.sheet.classList.remove('is-open');
  sheetState.mode = null;
  sheetState.id = null;
  clearTimeout(sheetState.hideTimer);
  sheetState.hideTimer = setTimeout(() => {
    el.sheet.hidden = true;
    el.sheetBody.innerHTML = '';
    unlockScroll();
  }, 380);
}

function setSheetHead({ title, left, right }) {
  el.sheetTitle.textContent = title;
  el.sheetLeft.textContent = left || '关闭';
  el.sheetRight.textContent = right || '';
  el.sheetRight.hidden = !right;
}

function getContact(id) {
  return state.all.find((item) => item.id === id) || null;
}

function paintSheet() {
  const { mode, id } = sheetState;
  if (mode === 'detail') {
    const contact = getContact(id);
    if (!contact) return closeSheet();
    setSheetHead({ title: '联系人', left: '关闭', right: '编辑' });
    el.sheetBody.innerHTML = detailHTML(contact);
  } else if (mode === 'edit') {
    const contact = id ? getContact(id) : null;
    if (id && !contact) return closeSheet();
    sheetState.tags = contact ? [...contact.tags] : [];
    setSheetHead({ title: contact ? '编辑联系人' : '新建联系人', left: '取消', right: '完成' });
    el.sheetBody.innerHTML = formHTML(contact);
    bindForm();
    if (!contact) {
      setTimeout(() => document.querySelector('.row__field[name="name"]')?.focus(), 380);
    }
  } else if (mode === 'menu') {
    setSheetHead({ title: '设置与备份', left: '关闭', right: '' });
    el.sheetBody.innerHTML = menuHTML();
  }
}

function detailHTML(contact) {
  const tags = contact.tags.length
    ? `<div class="detail-hero__tags">${contact.tags.map((tag) => `<span class="tag">${esc(tag)}</span>`).join('')}</div>`
    : '';

  const rows = [];
  if (contact.phone) {
    rows.push(`<div class="row row--stack">
      <div class="row__key">电话</div>
      <div class="row__line">
        <a class="row__val row__val--link" href="tel:${esc(contact.phone.replace(/[^\d+]/g, ''))}">${esc(formatPhone(contact.phone))}</a>
        <button type="button" class="row__copy" data-copy="${esc(contact.phone)}" aria-label="复制电话">${ICON.copy}</button>
      </div>
    </div>`);
  }
  if (contact.zip) {
    rows.push(`<div class="row row--stack">
      <div class="row__key">邮编</div>
      <div class="row__line">
        <span class="row__val">${esc(contact.zip)}</span>
        <button type="button" class="row__copy" data-copy="${esc(contact.zip)}" aria-label="复制邮编">${ICON.copy}</button>
      </div>
    </div>`);
  }
  if (contact.address) {
    rows.push(`<div class="row row--stack">
      <div class="row__key">地址</div>
      <div class="row__line">
        <span class="row__val">${esc(contact.address)}</span>
        <button type="button" class="row__copy" data-copy="${esc(contact.address)}" aria-label="复制地址">${ICON.copy}</button>
      </div>
    </div>`);
  }
  if (contact.note) {
    rows.push(`<div class="row row--stack">
      <div class="row__key">备注</div>
      <div class="row__line"><span class="row__val">${esc(contact.note)}</span></div>
    </div>`);
  }

  const copyAll = contact.zip || contact.address
    ? `<button type="button" class="btn-block" data-copy="${esc([contact.zip, contact.address].filter(Boolean).join(' '))}">复制完整收件地址</button>`
    : '';

  return `<div class="detail-hero">
      <div class="avatar">${esc(avatarChar(contact.name))}</div>
      <h3 class="detail-hero__name">${esc(contact.name)}</h3>
      ${tags}
    </div>
    <div class="group-list">${rows.join('') || '<div class="row"><span class="row__val row__value--empty">只记录了姓名</span></div>'}</div>
    ${copyAll}
    <button type="button" class="btn-block btn-block--danger" data-act="delete">删除联系人</button>`;
}

function formHTML(contact) {
  const value = (key) => esc(contact ? contact[key] : '');
  return `<form class="group-list" id="edit-form" novalidate>
      <label class="row"><span class="row__label">姓名</span>
        <input class="row__field" name="name" type="text" value="${value('name')}" placeholder="必填" autocomplete="off" enterkeyhint="next"></label>
      <label class="row"><span class="row__label">电话</span>
        <input class="row__field" name="phone" type="tel" value="${value('phone')}" placeholder="选填" autocomplete="off" enterkeyhint="next"></label>
      <label class="row"><span class="row__label">邮编</span>
        <input class="row__field" name="zip" type="text" inputmode="numeric" value="${value('zip')}" placeholder="选填" autocomplete="off" enterkeyhint="next"></label>
      <label class="row"><span class="row__label">地址</span>
        <textarea class="row__field" name="address" rows="2" placeholder="选填">${value('address')}</textarea></label>
      <label class="row"><span class="row__label">备注</span>
        <textarea class="row__field" name="note" rows="2" placeholder="选填">${value('note')}</textarea></label>
    </form>
    <div class="group-list">
      <div class="row">
        <span class="row__label">标签</span>
        <div class="tag-editor"><span id="tag-pills"></span>
          <input id="tag-input" class="tag-editor__input" type="text" placeholder="输入后回车添加" autocomplete="off" enterkeyhint="done"></div>
      </div>
      <div class="suggest" id="tag-suggest" hidden></div>
    </div>`;
}

function bindForm() {
  const form = $('#edit-form');
  const tagInput = $('#tag-input');

  form.querySelectorAll('textarea').forEach((area) => {
    const fit = () => {
      area.style.height = 'auto';
      area.style.height = `${Math.max(area.scrollHeight, 22)}px`;
    };
    area.addEventListener('input', fit);
    requestAnimationFrame(fit);
  });

  const commitTag = () => {
    const raw = tagInput.value.trim().replace(/[,，;；]/g, '').trim();
    if (!raw) return;
    if (!sheetState.tags.includes(raw)) sheetState.tags.push(raw);
    tagInput.value = '';
    paintTags();
  };

  tagInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ',' || event.key === '，') {
      event.preventDefault();
      commitTag();
    } else if (event.key === 'Backspace' && !tagInput.value && sheetState.tags.length) {
      sheetState.tags.pop();
      paintTags();
    }
  });
  tagInput.addEventListener('blur', commitTag);

  paintTags();
}

function paintTags() {
  const pills = $('#tag-pills');
  if (!pills) return;
  pills.innerHTML = sheetState.tags
    .map((tag) => `<span class="tag-pill">${esc(tag)}<button type="button" data-tag-remove="${esc(tag)}" aria-label="移除 ${esc(tag)}">${ICON.close}</button></span>`)
    .join('');

  const box = $('#tag-suggest');
  if (!box) return;
  const used = new Set(sheetState.tags);
  const candidates = tagStats(state.all).filter(({ tag }) => !used.has(tag)).slice(0, 12);
  if (!candidates.length) {
    box.hidden = true;
    return;
  }
  box.hidden = false;
  box.innerHTML = '<div class="suggest__title">已有标签</div><div class="suggest__list">'
    + candidates.map(({ tag }) => `<button type="button" class="chip" data-tag-add="${esc(tag)}">${esc(tag)}</button>`).join('')
    + '</div>';
}

function menuHTML() {
  const total = state.all.length;
  const tags = tagStats(state.all).length;
  const themeLabel = { auto: '自动', light: '浅色', dark: '深色' };

  return `<div class="group-list">
      <div class="row">
        <span class="row__label row__label--wide">外观</span>
        <div class="seg" id="seg-theme" role="group" aria-label="外观">
          ${['auto', 'light', 'dark'].map((key) => `<button type="button" class="seg__btn${prefs.theme === key ? ' is-on' : ''}"`
            + ` data-theme-opt="${key}" aria-pressed="${prefs.theme === key}">${themeLabel[key]}</button>`).join('')}
        </div>
      </div>
      <label class="row switch-row">
        <span class="row__label row__label--wide">拖动索引时自动展开分组</span>
        <input type="checkbox" id="pref-auto-expand"${prefs.autoExpand ? ' checked' : ''}>
        <span class="switch" aria-hidden="true"></span>
      </label>
    </div>
    <div class="group-list">
      <button type="button" class="row row--action" data-act="export">
        <span class="row__label row__label--wide">导出备份</span><span class="row__hint">JSON</span>${ICON.chevron}</button>
      <button type="button" class="row row--action" data-act="import">
        <span class="row__label row__label--wide">导入备份</span><span class="row__hint">JSON</span>${ICON.chevron}</button>
    </div>
    <div class="group-list">
      <div class="row"><span class="row__label row__label--wide">联系人</span><span class="row__hint">${total} 位 · ${tags} 个标签</span></div>
      <div class="row"><span class="row__label row__label--wide">存储位置</span><span class="row__hint">${storageMode()}</span></div>
      <div class="row"><span class="row__label row__label--wide">版本</span><span class="row__hint">${VERSION}</span></div>
    </div>
    <p class="menu-note">数据保存在本机浏览器中，不上传服务器。换设备或清理浏览器数据前，请先导出备份；把导出的 JSON 存进 iCloud Drive，即可在另一台设备导入。</p>`;
}

/* ------------------------------------------------------------------ 数据操作 */

async function commit(list, message) {
  state.all = list;
  renderTagbar();
  scheduleRender();
  try {
    await persistContacts(state.all);
    if (message) toast(message);
  } catch (error) {
    toast(error.message || '保存失败');
  }
}

function readForm() {
  const form = $('#edit-form');
  const data = {};
  for (const key of ['name', 'phone', 'zip', 'address', 'note']) {
    data[key] = form.elements[key].value.trim();
  }
  return data;
}

async function saveForm() {
  const data = readForm();
  if (!data.name) {
    toast('姓名不能为空');
    document.querySelector('.row__field[name="name"]')?.focus();
    return;
  }

  const now = Date.now();
  const tags = [...new Set(sheetState.tags.map((tag) => tag.trim()).filter(Boolean))];
  const id = sheetState.id;
  const existing = id ? getContact(id) : null;

  const record = normalize({
    ...(existing || {}),
    id: id || newId(),
    ...data,
    tags,
    createdAt: existing ? existing.createdAt : now,
    updatedAt: now,
  });

  const list = existing
    ? state.all.map((item) => (item.id === id ? record : item))
    : [...state.all, record];

  closeSheet();
  await commit(list, existing ? '已保存' : '已添加');
}

async function deleteContact(id) {
  const contact = getContact(id);
  if (!contact) return;
  const answer = await dialog({
    title: `删除「${contact.name}」？`,
    text: '这条记录将从本机移除，无法撤销。',
    actions: [
      { label: '删除', value: 'delete', style: 'danger' },
      { label: '取消', value: null, style: 'strong' },
    ],
  });
  if (answer !== 'delete') return;
  closeSheet();
  await commit(state.all.filter((item) => item.id !== id), '已删除');
}

async function exportBackup() {
  if (!state.all.length) {
    toast('还没有可导出的联系人');
    return;
  }

  const text = serialize(state.all);
  const stamp = new Date().toISOString().slice(0, 10);
  const filename = `明信片通讯录-${stamp}.json`;

  // iOS 走系统分享面板：可以直接「存储到文件」并自行选目录（含 iCloud Drive）。
  // 独立应用模式下 <a download> 在旧版 iOS 里不会触发任何下载，这条路更可靠。
  if (IS_IOS) {
    const file = new File([text], filename, { type: 'application/json' });
    if (navigator.canShare?.({ files: [file] })) {
      try {
        await navigator.share({ files: [file], title: '明信片通讯录备份' });
        toast('备份已保存到你选择的位置');
        return;
      } catch (error) {
        if (error?.name === 'AbortError') return;
        // 分享不可用时退回下面的下载方式
      }
    }
  }

  const blob = new Blob([text], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  toast('已保存到浏览器下载目录');
}

async function applyImport(incoming) {
  const answer = await dialog({
    title: `导入 ${incoming.length} 位联系人`,
    text: '合并会保留现有数据，同一条记录以更新时间较新的为准；替换会清空当前列表。',
    actions: [
      { label: '合并导入', value: 'merge', style: 'strong' },
      { label: '替换全部', value: 'replace', style: 'danger' },
      { label: '取消', value: null },
    ],
  });
  if (!answer) return;

  let list;
  if (answer === 'replace') {
    list = incoming.map((item) => normalize(item));
  } else {
    const map = new Map(state.all.map((item) => [item.id, item]));
    for (const item of incoming) {
      const existing = map.get(item.id);
      if (!existing || item.updatedAt > existing.updatedAt) map.set(item.id, normalize(item));
    }
    list = [...map.values()];
  }

  closeSheet();
  await commit(list.sort(compareContacts), `已导入，共 ${list.length} 位`);
}

/* ------------------------------------------------------------------ 事件 */

function bindEvents() {
  // 搜索
  el.q.addEventListener('input', () => {
    state.query = el.q.value;
    el.qClear.hidden = !state.query;
    scheduleRender();
    resetScroll();
  });

  el.qClear.addEventListener('click', () => {
    el.q.value = '';
    state.query = '';
    el.qClear.hidden = true;
    scheduleRender();
    el.q.focus();
  });

  // 标签筛选
  el.tagbar.addEventListener('click', (event) => {
    const chip = event.target.closest('[data-tag]');
    if (!chip) return;
    const tag = chip.dataset.tag;
    if (state.tags.has(tag)) state.tags.delete(tag);
    else state.tags.add(tag);
    renderTagbar();
    scheduleRender();
    resetScroll();
  });

  // 分组标题：点击折叠/展开
  el.list.addEventListener('click', (event) => {
    const head = event.target.closest('.group__head');
    if (head) {
      toggleGroup(head.dataset.sec);
      return;
    }
    const card = event.target.closest('.card');
    if (card) openSheet('detail', card.dataset.id);
  });
  el.list.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;

    const head = event.target.closest('.group__head');
    if (head) {
      event.preventDefault();
      toggleGroup(head.dataset.sec);
      return;
    }

    const card = event.target.closest('.card');
    if (!card) return;
    event.preventDefault();
    openSheet('detail', card.dataset.id);
  });

  // 字母索引（支持滑动）
  let scrubbing = false;
  const scrub = (clientY) => {
    const items = [...el.index.querySelectorAll('.index__item')];
    if (!items.length) return;
    let target = items[items.length - 1];
    for (const item of items) {
      const rect = item.getBoundingClientRect();
      if (clientY <= rect.bottom) { target = item; break; }
    }
    items.forEach((item) => item.classList.toggle('is-active', item === target));
    jumpTo(target.dataset.letter);
  };

  el.index.addEventListener('pointerdown', (event) => {
    scrubbing = true;
    el.index.setPointerCapture(event.pointerId);
    scrub(event.clientY);
  });
  el.index.addEventListener('pointermove', (event) => {
    if (scrubbing) scrub(event.clientY);
  });
  const stopScrub = () => {
    scrubbing = false;
    el.index.querySelectorAll('.index__item').forEach((item) => item.classList.remove('is-active'));
  };
  el.index.addEventListener('pointerup', stopScrub);
  el.index.addEventListener('pointercancel', stopScrub);

  // 悬浮按钮与菜单
  el.fab.addEventListener('click', () => openSheet('edit', null));
  el.menu.addEventListener('click', () => openSheet('menu', null));

  // 设置项开关（label 包住 input，点击整行即可切换）
  el.sheet.addEventListener('change', (event) => {
    if (event.target.id !== 'pref-auto-expand') return;
    prefs.autoExpand = event.target.checked;
    writePrefs();
  });

  // 弹层内部（事件委托）
  el.sheet.addEventListener('click', async (event) => {
    const target = event.target;

    if (target.closest('[data-act="dismiss"]')) return closeSheet();

    const left = target.closest('[data-act="left"]');
    if (left) return closeSheet();

    const right = target.closest('[data-act="right"]');
    if (right) {
      if (sheetState.mode === 'edit') return saveForm();
      if (sheetState.mode === 'detail') {
        const id = sheetState.id;
        return openSheet('edit', id);
      }
      return;
    }

    const copyBtn = target.closest('[data-copy]');
    if (copyBtn) return copyText(copyBtn.dataset.copy, '已复制到剪贴板');

    const themeBtn = target.closest('[data-theme-opt]');
    if (themeBtn) {
      prefs.theme = themeBtn.dataset.themeOpt;
      writePrefs();
      applyTheme();
      themeBtn.parentElement.querySelectorAll('.seg__btn').forEach((btn) => {
        const on = btn === themeBtn;
        btn.classList.toggle('is-on', on);
        btn.setAttribute('aria-pressed', String(on));
      });
      return;
    }

    const tagRemove = target.closest('[data-tag-remove]');
    if (tagRemove) {
      sheetState.tags = sheetState.tags.filter((tag) => tag !== tagRemove.dataset.tagRemove);
      paintTags();
      return;
    }

    const tagAdd = target.closest('[data-tag-add]');
    if (tagAdd) {
      const tag = tagAdd.dataset.tagAdd;
      if (!sheetState.tags.includes(tag)) sheetState.tags.push(tag);
      paintTags();
      return;
    }

    const action = target.closest('[data-act]');
    if (!action) return;

    switch (action.dataset.act) {
      case 'delete': return deleteContact(sheetState.id);
      case 'export': return exportBackup();
      case 'import': return el.importFile.click();
      default: return;
    }
  });

  // 导入文件
  el.importFile.addEventListener('change', async () => {
    const file = el.importFile.files?.[0];
    el.importFile.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const incoming = parseImport(text);
      await applyImport(incoming);
    } catch (error) {
      toast(error instanceof SyntaxError ? '文件不是有效的 JSON' : (error.message || '导入失败'));
    }
  });

  // 键盘
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !el.sheet.hidden) closeSheet();
    if ((event.metaKey || event.ctrlKey) && event.key === 'k') {
      event.preventDefault();
      el.q.focus();
      el.q.select();
    }
  });

  // 滚动：工具栏分隔线与吸顶状态
  let scrollPending = 0;
  window.addEventListener('scroll', () => {
    if (scrollPending) return;
    scrollPending = requestAnimationFrame(() => {
      scrollPending = 0;
      el.toolbar.classList.toggle('is-stuck', window.scrollY > el.hero.offsetHeight - toolbarHeight);
    });
  }, { passive: true });

  // 尺寸变化：更新吸顶高度
  const syncToolbar = () => {
    toolbarHeight = el.toolbar.offsetHeight;
    document.documentElement.style.setProperty('--toolbar-h', `${toolbarHeight}px`);
  };
  new ResizeObserver(syncToolbar).observe(el.toolbar);
  window.addEventListener('resize', syncToolbar);

  // 安装提示
  $('#hintbar-close').addEventListener('click', () => {
    el.hintbar.classList.remove('is-on');
    document.body.classList.remove('has-hint');
    setTimeout(() => { el.hintbar.hidden = true; }, 400);
    localStorage.setItem('postcard:hint-dismissed', '1');
  });
  $('#hintbar-how').addEventListener('click', async () => {
    if (deferredInstall) {
      deferredInstall.prompt();
      const result = await deferredInstall.userChoice;
      if (result.outcome === 'accepted') hideHint();
      deferredInstall = null;
      return;
    }
    await dialog({
      title: '添加到主屏幕',
      text: IS_IOS
        ? '在 Safari 中点底部「分享」按钮，向下找到「添加到主屏幕」，即可像 App 一样打开并可离线使用。'
        : '在 Chrome 地址栏右侧点击安装图标，或打开菜单选择「安装明信片通讯录」/「添加到主屏幕」，之后即可作为独立应用离线使用。',
      actions: [{ label: '知道了', value: null, style: 'strong' }],
    });
  });

  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    deferredInstall = event;
  });
}

function jumpTo(letter) {
  const head = el.list.querySelector(`.group__head[data-sec="${CSS.escape(letter)}"]`);
  if (!head) return;

  // 目标分组若折叠，展开后才看得到内容；该行为可在设置里关闭
  if (prefs.autoExpand && state.collapsed.has(letter)) toggleGroup(letter);

  const top = head.getBoundingClientRect().top + window.scrollY - toolbarHeight - 4;
  window.scrollTo({ top: Math.max(top, 0) });
}

/** 折叠/展开单个字母分组。只切换 class，不重建列表，避免滚动位置跳动。 */
function toggleGroup(letter) {
  const section = el.list.querySelector(`.group[data-group="${CSS.escape(letter)}"]`);
  if (!section) return;

  const collapsed = !state.collapsed.has(letter);
  if (collapsed) state.collapsed.add(letter);
  else state.collapsed.delete(letter);

  section.classList.toggle('is-collapsed', collapsed);
  section.querySelector('.group__head')?.setAttribute('aria-expanded', String(!collapsed));
  writeCollapsed();
}

function resetScroll() {
  const heroBottom = el.hero.offsetHeight;
  if (window.scrollY > heroBottom) window.scrollTo({ top: heroBottom });
}

function hideHint() {
  el.hintbar.classList.remove('is-on');
  document.body.classList.remove('has-hint');
  setTimeout(() => { el.hintbar.hidden = true; }, 400);
}

/* ------------------------------------------------------------------ 启动 */

/** 尽早注册 Service Worker：必须在任何 await 之前调用，
    否则 load 事件可能已经触发，注册逻辑会被永久跳过。 */
function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return;
  const start = () => navigator.serviceWorker.register('./sw.js').catch(() => {});
  if (document.readyState === 'complete') start();
  else window.addEventListener('load', start, { once: true });
}

/** 申请持久化存储。默认是「尽力保存」，Chrome 在磁盘紧张时会按 LRU 清理；
    授予后数据不再被自动回收。首次调用可能被静默拒绝，不影响使用。 */
function requestPersistence() {
  if (!navigator.storage?.persist) return;
  navigator.storage.persisted()
    .then((granted) => (granted ? true : navigator.storage.persist()))
    .catch(() => {});
}

/** 抑制双击缩放。
    CSS 的 touch-action: manipulation 已能覆盖大部分场景，但 iOS Safari
    对部分元素的实现不一致，这里补一层：只拦截 300ms 内的第二次 touchend，
    因此单击、长按、拖拽都不受影响。输入类元素直接放行，避免干扰光标定位。 */
function suppressDoubleTapZoom() {
  let lastTap = 0;
  document.addEventListener('touchend', (event) => {
    const target = event.target;
    if (target instanceof Element && target.closest('input, textarea, select, [contenteditable]')) {
      lastTap = 0;
      return;
    }
    const now = Date.now();
    if (now - lastTap <= 300) event.preventDefault();
    lastTap = now;
  }, { passive: false });

  // 双指缩放（Safari 专有事件），仅在独立应用模式下禁用
  if (window.matchMedia('(display-mode: standalone)').matches || navigator.standalone) {
    document.addEventListener('gesturestart', (event) => event.preventDefault());
  }
}

async function boot() {
  registerServiceWorker();
  requestPersistence();
  readPrefs();
  applyTheme();
  bindEvents();
  suppressDoubleTapZoom();

  state.collapsed = readCollapsed();

  try {
    const list = await loadContacts();
    // 已有派生字段的记录直接复用，避免每次启动重复做拼音转换
    state.all = list.map((item) => {
      const record = { ...item, tags: Array.isArray(item.tags) ? item.tags : [] };
      return record.idx && record.sortKey ? record : normalize(record);
    });
  } catch {
    state.all = [];
  }

  renderTagbar();
  render();
  requestAnimationFrame(() => {
    toolbarHeight = el.toolbar.offsetHeight;
    document.documentElement.style.setProperty('--toolbar-h', `${toolbarHeight}px`);
  });

  // 安装提示：独立模式或已手动关闭时不显示
  const standalone = window.matchMedia('(display-mode: standalone)').matches
    || navigator.standalone === true;
  if (!standalone && !localStorage.getItem('postcard:hint-dismissed')) {
    setTimeout(() => {
      el.hintbar.hidden = false;
      document.body.classList.add('has-hint');
      requestAnimationFrame(() => el.hintbar.classList.add('is-on'));
    }, 2600);
  }
}

boot();
