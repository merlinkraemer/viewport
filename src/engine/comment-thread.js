import './comments.css';
import { MAX_COMMENT_IMAGES, clipboardImages, commentImageUrl, prepareImage } from './comment-images.js';
import { storageKey } from './config.js';
import { isPhone } from './phone.js';

const PANEL_WIDTH = 300;
const EDGE = 8;

function pad2(value) {
  return String(value).padStart(2, '0');
}

function formatTime(iso) {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return '';
  return `${pad2(at.getMonth() + 1)}-${pad2(at.getDate())} ${pad2(at.getHours())}:${pad2(at.getMinutes())}`;
}

function button(className, text, onClick) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = className;
  btn.textContent = text;
  btn.addEventListener('click', onClick);
  return btn;
}

function submitOnModEnter(textarea, submit) {
  textarea.addEventListener('keydown', (event) => {
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
      event.preventDefault();
      submit();
    }
  });
}

function submitOnEnter(textarea, submit) {
  textarea.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
    event.preventDefault();
    submit();
  });
}

function renderImages(images) {
  const row = document.createElement('div');
  row.className = 'comment-images';
  images.forEach((image, index) => {
    const link = document.createElement('a');
    link.className = 'comment-image';
    link.href = commentImageUrl(image);
    link.target = '_blank';
    link.rel = 'noopener';
    link.setAttribute('aria-label', `Open image ${index + 1}`);
    const img = document.createElement('img');
    img.src = link.href;
    img.alt = `Image ${index + 1}`;
    img.loading = 'lazy';
    link.appendChild(img);
    row.appendChild(link);
  });
  return row;
}

function loadDrafts() {
  try {
    const parsed = JSON.parse(localStorage.getItem(storageKey('comment-drafts')) || '{}');
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function persistDrafts(drafts) {
  try {
    localStorage.setItem(storageKey('comment-drafts'), JSON.stringify(drafts));
  } catch {
    return;
  }
}

export function createCommentThread(store, { onClose } = {}) {
  let panel = null;
  let titleEl = null;
  let listEl = null;
  let statusEl = null;
  let composer = null;
  let trayEl = null;
  let addBtn = null;
  let pendingImages = [];
  let artboardId = null;
  let anchor = null;
  let editing = null;
  let errorText = '';
  const drafts = loadDrafts();

  function setDraft(id, text) {
    if (text) drafts[id] = text;
    else delete drafts[id];
    persistDrafts(drafts);
  }

  async function run(task) {
    errorText = '';
    try {
      await task();
    } catch (err) {
      errorText = err.message;
    }
    render();
  }

  function sortedComments() {
    return [...store.list(artboardId)].sort((a, b) => (
      Number(Boolean(a.resolved)) - Number(Boolean(b.resolved)) || String(a.at).localeCompare(String(b.at))
    ));
  }

  function renderComment(comment) {
    const item = document.createElement('div');
    item.className = 'comment-item';
    item.classList.toggle('comment-item--resolved', Boolean(comment.resolved));
    item.dataset.commentId = comment.id;

    const meta = document.createElement('div');
    meta.className = 'comment-meta';
    const time = document.createElement('span');
    time.textContent = formatTime(comment.at);
    meta.appendChild(time);
    if (comment.by) {
      const by = document.createElement('span');
      by.className = 'comment-by';
      by.textContent = comment.by;
      meta.appendChild(by);
    }
    const spacer = document.createElement('span');
    spacer.className = 'comment-spacer';
    meta.appendChild(spacer);

    if (editing?.id === comment.id) {
      const input = document.createElement('textarea');
      input.className = 'comment-input comment-edit';
      input.value = editing.text;
      input.addEventListener('input', () => {
        editing.text = input.value;
      });
      const save = () => {
        const text = editing.text.trim();
        if (!text) return;
        editing = null;
        run(() => store.update(artboardId, comment.id, { text }));
      };
      submitOnModEnter(input, save);
      meta.append(
        button('comment-action', 'Cancel', () => {
          editing = null;
          render();
        }),
        button('comment-action comment-action--primary', 'Save', save),
      );
      item.append(input, meta);
      requestAnimationFrame(() => input.focus());
      return item;
    }

    const text = document.createElement('div');
    text.className = 'comment-text';
    text.textContent = comment.text;
    text.hidden = !comment.text;
    const images = Array.isArray(comment.images) && comment.images.length ? [renderImages(comment.images)] : [];
    meta.append(
      button('comment-action', 'Edit', () => {
        editing = { id: comment.id, text: comment.text };
        render();
      }),
      button('comment-action', comment.resolved ? 'Reopen' : 'Resolve', () => {
        run(() => store.update(artboardId, comment.id, { resolved: !comment.resolved }));
      }),
    );
    item.append(text, ...images, meta);
    return item;
  }

  function renderTray() {
    if (!trayEl) return;
    trayEl.hidden = !pendingImages.length;
    trayEl.replaceChildren(...pendingImages.map((image, index) => {
      const thumb = document.createElement('span');
      thumb.className = 'comment-pending-image';
      const img = document.createElement('img');
      img.src = image;
      img.alt = `Pasted image ${index + 1}`;
      const remove = button('comment-pending-remove', '×', () => {
        pendingImages.splice(index, 1);
        renderTray();
      });
      remove.setAttribute('aria-label', `Remove image ${index + 1}`);
      thumb.append(img, remove);
      return thumb;
    }));
  }

  async function addPastedImages(files) {
    const room = MAX_COMMENT_IMAGES - pendingImages.length;
    errorText = files.length > room ? `Up to ${MAX_COMMENT_IMAGES} images per comment` : '';
    for (const file of files.slice(0, Math.max(0, room))) {
      try {
        pendingImages.push(await prepareImage(file));
      } catch (err) {
        errorText = `Image not added: ${err.message}`;
      }
    }
    renderTray();
    render();
  }

  function render() {
    if (!panel) return;
    const comments = sortedComments();
    const open = comments.filter((comment) => !comment.resolved).length;
    titleEl.textContent = `${artboardId} · ${open} open`;
    listEl.replaceChildren(...comments.map(renderComment));
    if (!comments.length) {
      const empty = document.createElement('div');
      empty.className = 'comment-empty';
      empty.textContent = 'No comments yet.';
      listEl.appendChild(empty);
    }
    const available = store.isAvailable();
    composer.disabled = !available;
    addBtn.disabled = !available;
    statusEl.textContent = errorText || (available ? '' : `Read only: ${store.error() || 'no comments server'}`);
    statusEl.hidden = !statusEl.textContent;
    position();
  }

  function keepAboveKeyboard() {
    if (!panel || !isPhone() || !window.visualViewport) return;
    const { height, offsetTop } = window.visualViewport;
    panel.style.setProperty('--sheet-bottom', `${Math.max(0, window.innerHeight - height - offsetTop)}px`);
  }

  function position() {
    if (panel && isPhone()) {
      keepAboveKeyboard();
      return;
    }
    if (!panel || !anchor?.isConnected) return;
    const rect = anchor.getBoundingClientRect();
    const left = Math.min(Math.max(EDGE, rect.right - PANEL_WIDTH), window.innerWidth - PANEL_WIDTH - EDGE);
    let top = rect.bottom + 6;
    if (top + panel.offsetHeight > window.innerHeight - EDGE) {
      top = Math.max(EDGE, rect.top - panel.offsetHeight - 6);
    }
    panel.style.left = `${left}px`;
    panel.style.top = `${top}px`;
  }

  function onOutside(event) {
    if (panel && !panel.contains(event.target) && !anchor?.contains(event.target)) close();
  }

  function onKey(event) {
    if (event.key === 'Escape' && panel) close();
  }

  function close() {
    const wasOpen = Boolean(panel);
    panel?.remove();
    panel = null;
    artboardId = null;
    anchor = null;
    editing = null;
    errorText = '';
    pendingImages = [];
    trayEl = null;
    document.removeEventListener('pointerdown', onOutside, true);
    document.removeEventListener('keydown', onKey);
    window.visualViewport?.removeEventListener('resize', keepAboveKeyboard);
    window.visualViewport?.removeEventListener('scroll', keepAboveKeyboard);
    if (wasOpen) onClose?.();
  }

  function build() {
    panel = document.createElement('div');
    panel.className = 'comment-thread';
    if (!isPhone()) panel.style.width = `${PANEL_WIDTH}px`;

    const header = document.createElement('div');
    header.className = 'comment-thread-header';
    titleEl = document.createElement('span');
    titleEl.className = 'comment-thread-title';
    header.append(titleEl, button('comment-action', '✕', close));

    listEl = document.createElement('div');
    listEl.className = 'comment-list';

    composer = document.createElement('textarea');
    composer.className = 'comment-input';
    composer.placeholder = isPhone() ? 'Add a comment…' : 'Add a comment… (Enter)';
    composer.value = drafts[artboardId] || '';
    composer.addEventListener('input', () => setDraft(artboardId, composer.value));
    composer.addEventListener('paste', (event) => {
      const files = clipboardImages(event.clipboardData);
      if (!files.length) return;
      event.preventDefault();
      addPastedImages(files);
    });
    trayEl = document.createElement('div');
    trayEl.className = 'comment-pending';
    trayEl.hidden = true;
    const add = () => {
      const text = composer.value.trim();
      const images = pendingImages;
      if (!text && !images.length) return;
      const boardId = artboardId;
      const boardAnchor = anchor;
      composer.value = '';
      pendingImages = [];
      renderTray();
      setDraft(boardId, '');
      composer.blur();
      if (!isPhone()) close();
      run(async () => {
        try {
          await store.add(boardId, text, images);
        } catch (err) {
          setDraft(boardId, text);
          if (artboardId !== boardId) open(boardId, boardAnchor);
          if (artboardId === boardId) {
            pendingImages = [...images, ...pendingImages].slice(0, MAX_COMMENT_IMAGES);
            renderTray();
          }
          throw err;
        }
      });
    };
    if (!isPhone()) submitOnEnter(composer, add);
    addBtn = button('comment-action comment-action--primary', 'Comment', add);

    const footer = document.createElement('div');
    footer.className = 'comment-composer';
    statusEl = document.createElement('div');
    statusEl.className = 'comment-status';
    footer.append(trayEl, composer, statusEl, addBtn);

    panel.append(header, listEl, footer);
    document.body.appendChild(panel);
  }

  function open(id, anchorEl) {
    if (panel && artboardId === id) {
      close();
      return;
    }
    close();
    artboardId = id;
    anchor = anchorEl;
    build();
    render();
    document.addEventListener('pointerdown', onOutside, true);
    document.addEventListener('keydown', onKey);
    window.visualViewport?.addEventListener('resize', keepAboveKeyboard);
    window.visualViewport?.addEventListener('scroll', keepAboveKeyboard);
    if (!isPhone()) requestAnimationFrame(() => composer?.focus());
    store.load();
  }

  return {
    open,
    close,
    refresh: render,
    reposition: position,
  };
}
