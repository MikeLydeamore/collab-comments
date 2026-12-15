(() => {
  'use strict';
  let pendingPreviewInput;
  let bootstrapPreview;
  // The dependency script is emitted in <head>; Quarto's preview event is
  // dispatched before DOMContentLoaded. Keep this listener available before
  // the body config block exists, then bootstrap after initialisation.
  document.addEventListener('quarto-preview-initialized', event => {
    const inputFile = event.detail?.inputFile;
    if (typeof bootstrapPreview === 'function') {
      void bootstrapPreview(inputFile);
    } else {
      pendingPreviewInput = inputFile;
    }
  });

  const initialize = () => {
    const config = document.getElementById('collab-comments-config');
    let cfg;
    try {
      cfg = config && JSON.parse(config.textContent || '');
    } catch {
      return;
    }
    if (!cfg) return;

    let bridge;
    const live = () => Boolean(bridge?.endpoint && bridge?.token && bridge?.filePath);
    const root = document.querySelector('main, article, #quarto-document-content') || document.body;
    // Not an <aside>: Quarto treats every aside as margin content and collapses
    // its table of contents when one overlaps it.
    const tray = document.createElement('div');
    tray.id = 'collab-comments-tray';
    tray.setAttribute('role', 'complementary');
    tray.setAttribute('aria-label', 'Document comments');
    document.body.append(tray);

    let state = {
      comments: Array.isArray(cfg.comments) ? cfg.comments : [],
      author: '',
      sourceHash: '',
      etag: '',
      sourceText: '',
    };
    let refreshing = false;
    let layoutFrame = 0;
    // Room kept free at the bottom of the window for the reviewer's feedback bar.
    let barSpace = 0;
    const commentRanges = new Map();

    // ---- Small DOM helpers -------------------------------------------------

    const text = (tag, value, className) => {
      const item = document.createElement(tag);
      if (className) item.className = className;
      item.textContent = value || '';
      return item;
    };

    const button = (label, fn, className) => {
      const item = text('button', label, className);
      item.type = 'button';
      item.addEventListener('click', fn);
      return item;
    };

    const palette = ['#0f6cbd', '#5c2e91', '#038387', '#c239b3', '#ca5010', '#107c10', '#8a6116', '#744da9'];

    const initials = name => (name || '?')
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map(part => part[0] || '')
      .join('')
      .toUpperCase() || '?';

    const avatar = name => {
      const seed = [...(name || '?')].reduce((sum, char) => sum + char.charCodeAt(0), 0);
      const item = text('span', initials(name), 'collab-comments-avatar');
      item.setAttribute('aria-hidden', 'true');
      item.style.background = palette[seed % palette.length];
      return item;
    };

    const formatTime = value => {
      const date = value ? new Date(value) : null;
      if (!date || Number.isNaN(date.getTime())) return 'unknown time';
      return date.toLocaleString(undefined, {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      });
    };

    const meta = (name, timestamp) => {
      const box = document.createElement('div');
      box.className = 'collab-comments-meta';
      box.append(
        text('span', name || 'Unknown', 'collab-comments-author'),
        text('span', formatTime(timestamp), 'collab-comments-time'),
      );
      return box;
    };

    const head = (name, timestamp) => {
      const header = document.createElement('header');
      header.className = 'collab-comments-head';
      header.append(avatar(name), meta(name, timestamp));
      return header;
    };

    // The text a dialog is about, quoted at its top because the dialog's
    // backdrop hides the page. Long selections keep their start and end.
    const QUOTE_LIMIT = 240;
    const selectionQuote = value => {
      let shown = (value || '').replace(/\s+/g, ' ').trim();
      if (!shown) return null;
      if (shown.length > QUOTE_LIMIT) shown = `${shown.slice(0, 160).trimEnd()} … ${shown.slice(-60).trimStart()}`;
      const quote = text('blockquote', shown, 'collab-comments-modal-quote');
      quote.setAttribute('aria-label', 'Selected text');
      return quote;
    };

    // ---- Document text and anchoring --------------------------------------

    const outputSelector = '.cell-output, .cell-output-display, .cell-output-stdout, .cell-output-stderr, .code-output';
    const uiSelector = '#collab-comments-tray, #collab-comments-config, #collab-comments-note, #collab-comments-feedback-bar, #collab-comments-message, .collab-comments-selection-tools';

    const isDocumentText = node => {
      const parent = node.parentElement;
      return Boolean(parent && !parent.closest(`${uiSelector}, script, style, noscript, template, ${outputSelector}`));
    };

    const inGeneratedOutput = node => {
      const element = node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement;
      return Boolean(element?.closest(outputSelector));
    };

    const rangeIntersectsGeneratedOutput = range => [...root.querySelectorAll(outputSelector)]
      .some(output => range.intersectsNode(output));

    const documentMap = () => {
      const nodes = [];
      let content = '';
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
        acceptNode: node => (isDocumentText(node) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT),
      });
      let node;
      while ((node = walker.nextNode())) {
        const start = content.length;
        content += node.nodeValue;
        nodes.push({ node, start, end: content.length });
      }
      return { content, nodes };
    };

    // Length of the common prefix (or suffix) of two strings, up to 120.
    const score = (left, right, suffix) => {
      const limit = Math.min(left.length, right.length, 120);
      let count = 0;
      const same = () => (suffix
        ? left[left.length - count - 1] === right[right.length - count - 1]
        : left[count] === right[count]);
      while (count < limit && same()) count++;
      return count;
    };

    // Start of the exact match of selected.text whose context fits best, or
    // null when there is no match or the best two are tied.
    const locate = (content, selected) => {
      const options = [];
      for (let from = 0; from <= content.length - selected.text.length;) {
        const start = content.indexOf(selected.text, from);
        if (start < 0) break;
        const before = score(content.slice(0, start), selected.before, true);
        const after = score(content.slice(start + selected.text.length), selected.after, false);
        options.push({ start, score: before * 4 + after * 4 });
        from = start + Math.max(1, selected.text.length);
      }
      options.sort((a, b) => b.score - a.score);
      if (!options.length) return null;
      if (options.length > 1 && options[0].score === options[1].score) return null;
      return options[0].start;
    };

    const nodeAt = (nodes, offset, end) => nodes.find(item => (end
      ? item.start < offset && offset <= item.end
      : item.start <= offset && offset < item.end));

    const anchor = comment => {
      if (!comment.selectedText) return null;
      const source = documentMap();
      const selected = {
        text: comment.selectedText,
        before: comment.contextBefore || '',
        after: comment.contextAfter || '',
      };
      const exact = locate(source.content, selected);
      const located = exact === null
        ? globalThis.CollabCommentsAnchors?.locateRenderedRange(source.content, selected)
        : { start: exact, end: exact + comment.selectedText.length };
      if (!located) return null;
      const first = nodeAt(source.nodes, located.start, false);
      const last = nodeAt(source.nodes, located.end, true);
      if (!first || !last) return null;
      const range = document.createRange();
      range.setStart(first.node, located.start - first.start);
      range.setEnd(last.node, located.end - last.start);
      return range;
    };

    const paintHighlights = (active, resolved, mine = []) => {
      if (!window.Highlight || typeof CSS === 'undefined' || !CSS.highlights) return;
      CSS.highlights.set('collab-comments-active', new Highlight(...active));
      CSS.highlights.set('collab-comments-resolved', new Highlight(...resolved));
      CSS.highlights.set('collab-comments-mine', new Highlight(...mine));
    };

    const revealCard = id => {
      const card = tray.querySelector(`[data-comment-id="${CSS.escape(id)}"]`);
      if (!card) return;
      card.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
      card.classList.add('collab-comments-card-flash');
      window.setTimeout(() => card.classList.remove('collab-comments-card-flash'), 1400);
    };

    const caretAt = (x, y) => {
      if (typeof document.caretRangeFromPoint === 'function') return document.caretRangeFromPoint(x, y);
      if (typeof document.caretPositionFromPoint === 'function') {
        const point = document.caretPositionFromPoint(x, y);
        if (!point) return null;
        const range = document.createRange();
        range.setStart(point.offsetNode, point.offset);
        range.collapse(true);
        return range;
      }
      return null;
    };

    // Offset of a DOM boundary point in documentMap's text, which leaves out
    // scripts (including the embedded configuration) and comment UI.
    const textOffset = (source, container, offset) => {
      if (container.nodeType === Node.TEXT_NODE) {
        const entry = source.nodes.find(item => item.node === container);
        if (entry) return entry.start + offset;
      }
      const point = document.createRange();
      point.setStart(container, offset);
      const next = source.nodes.find(item => point.comparePoint(item.node, 0) >= 0);
      return next ? next.start : source.content.length;
    };

    // The current selection as { text, before, after }, if it can be commented on.
    const selectedContext = () => {
      const selected = window.getSelection();
      if (!selected || selected.isCollapsed || !selected.toString().trim()) return { kind: 'none' };
      if (!root.contains(selected.anchorNode) || !root.contains(selected.focusNode)) return { kind: 'invalid' };
      if (inGeneratedOutput(selected.anchorNode) || inGeneratedOutput(selected.focusNode)) return { kind: 'invalid' };
      const range = selected.getRangeAt(0);
      if (rangeIntersectsGeneratedOutput(range)) return { kind: 'invalid' };
      const source = documentMap();
      const start = textOffset(source, range.startContainer, range.startOffset);
      const end = textOffset(source, range.endContainer, range.endOffset);
      if (end <= start || !source.content.slice(start, end).trim()) return { kind: 'invalid' };
      const value = {
        text: source.content.slice(start, end),
        before: source.content.slice(Math.max(0, start - 120), start),
        after: source.content.slice(end, end + 120),
      };
      const mapped = !state.sourceText
        || locate(state.sourceText, value) !== null
        || globalThis.CollabCommentsAnchors?.locateSourceRange(state.sourceText, value);
      return mapped ? { kind: 'valid', value } : { kind: 'invalid' };
    };

    // ---- In-page messages and confirmations --------------------------------

    // Show a short message. While a comment dialog is open it goes inside the
    // dialog (the page behind is covered); otherwise it is a dismissible note
    // at the bottom of the window that screen readers announce.
    let messageTimer = 0;
    const notify = message => {
      const dialog = document.querySelector('dialog.collab-comments-modal[open]');
      if (dialog) {
        dialog.querySelector('.collab-comments-modal-error')?.remove();
        const error = text('p', message, 'collab-comments-modal-error');
        error.setAttribute('role', 'alert');
        dialog.querySelector('.collab-comments-modal-footer').before(error);
        return;
      }
      document.getElementById('collab-comments-message')?.remove();
      const box = document.createElement('div');
      box.id = 'collab-comments-message';
      box.setAttribute('role', 'status');
      box.append(text('span', message));
      const close = button('Dismiss', () => box.remove(), 'collab-comments-note-close');
      close.setAttribute('aria-label', 'Dismiss this message');
      box.append(close);
      document.body.append(box);
      window.clearTimeout(messageTimer);
      messageTimer = window.setTimeout(() => box.remove(), 8000);
    };

    // Ask before a destructive action; resolves to true when confirmed.
    const confirmAction = (message, confirmLabel) => new Promise(resolve => {
      const box = document.createElement('dialog');
      box.className = 'collab-comments-modal collab-comments-confirm';
      let confirmed = false;
      const footer = document.createElement('div');
      footer.className = 'collab-comments-modal-footer';
      const cancel = button('Cancel', () => box.close(), 'ghost');
      footer.append(cancel, button(confirmLabel, () => {
        confirmed = true;
        box.close();
      }, 'danger'));
      box.append(text('p', message), footer);
      box.addEventListener('close', () => {
        box.remove();
        resolve(confirmed);
      });
      document.body.append(box);
      box.showModal();
      cancel.focus();
    });

    // ---- Live preview: actions sent to VS Code -----------------------------

    // Send an action; resolves to true when VS Code accepted it.
    const call = async action => {
      if (!live()) return false;
      try {
        const response = await fetch(`${bridge.endpoint}/v1/actions?filePath=${encodeURIComponent(bridge.filePath)}`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${bridge.token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify(action),
        });
        const result = await response.json().catch(() => ({}));
        if (response.status === 401) {
          const inputFile = bridge.filePath;
          bridge = undefined;
          await bootstrap(inputFile);
          notify('Preview access was renewed. Please repeat the action.');
          return false;
        }
        if (!response.ok) {
          notify(result.error || 'Preview comment action was rejected.');
          return false;
        }
        if (result.comments) {
          state = result;
          render();
        }
        return true;
      } catch {
        notify('Preview bridge is unavailable. Refresh after VS Code reconnects.');
        return false;
      }
    };

    // Replies being typed in live preview, by thread. The tray is rebuilt on
    // every state change and resize, so the inputs themselves do not last.
    const replyDrafts = new Map();

    // What had focus in the tray (a card, or a reply input and where its
    // caret was) before a rebuild, so it can be given back afterwards.
    const savedFocus = () => {
      const active = document.activeElement;
      if (!active || !tray.contains(active)) return null;
      const threadId = active.closest('[data-comment-id]')?.dataset.commentId;
      if (!threadId) return null;
      if (active.matches('.collab-comments-card')) return { threadId, card: true };
      if (!active.matches('.collab-comments-reply-row input')) return null;
      return { threadId, start: active.selectionStart, end: active.selectionEnd, direction: active.selectionDirection };
    };

    const restoreFocus = saved => {
      if (!saved) return;
      const card = tray.querySelector(`[data-comment-id="${CSS.escape(saved.threadId)}"]`);
      if (saved.card) {
        card?.focus({ preventScroll: true });
        return;
      }
      const input = card?.querySelector('.collab-comments-reply-row input');
      if (!input) return;
      input.focus({ preventScroll: true });
      input.setSelectionRange(saved.start, saved.end, saved.direction);
    };

    // The dialog for a new comment or suggested edit in live preview. A
    // suggestion replaces the selected text (empty to delete it); its reason
    // is optional.
    const modal = (selected, kind = 'comment') => {
      const suggesting = kind === 'suggestion';
      const box = document.createElement('dialog');
      box.className = 'collab-comments-modal';
      const author = document.createElement('input');
      author.value = state.author || '';
      author.placeholder = 'Your name';
      const replacement = document.createElement('textarea');
      replacement.rows = 3;
      replacement.value = selected.text.replace(/\s+/g, ' ').trim();
      replacement.setAttribute('aria-label', 'Replacement text');
      const body = document.createElement('textarea');
      body.placeholder = suggesting ? 'Why? (optional)' : 'Add a comment…';
      body.rows = suggesting ? 2 : 4;
      const submit = async () => {
        if (!author.value.trim()) {
          author.focus();
          return;
        }
        if (suggesting && replacement.value.replace(/\s+/g, ' ').trim() === selected.text.replace(/\s+/g, ' ').trim()) {
          notify('Change the text to suggest an edit.');
          replacement.focus();
          return;
        }
        if (!suggesting && !body.value.trim()) {
          body.focus();
          return;
        }
        const common = { sourceHash: state.sourceHash, selection: selected, author: author.value.trim() };
        const added = await call(suggesting
          ? { type: 'suggest', ...common, newText: replacement.value, text: body.value.trim() }
          : { type: 'add', ...common, text: body.value.trim() });
        if (added) box.close();
      };
      const footer = document.createElement('div');
      footer.className = 'collab-comments-modal-footer';
      footer.append(button('Cancel', () => box.close(), 'ghost'), button(suggesting ? 'Suggest' : 'Comment', submit));
      box.append(text('h3', suggesting ? 'Suggest a change' : 'New comment'), head(author.value || '', ''));
      const quote = selectionQuote(selected.text);
      if (quote) box.append(quote);
      box.append(author);
      if (suggesting) {
        box.append(text('label', 'Replace the selected text with:', 'collab-comments-modal-label'), replacement);
      }
      box.append(body, footer);
      author.addEventListener('input', () => {
        box.querySelector('.collab-comments-head').replaceWith(head(author.value || '', ''));
      });
      box.addEventListener('close', () => box.remove());
      document.body.append(box);
      box.showModal();
      if (suggesting) {
        replacement.focus();
        replacement.select();
      } else {
        body.focus();
      }
    };

    const controls = (card, comment, repliesBox) => {
      if (!live()) return;
      const actions = document.createElement('div');
      actions.className = 'collab-comments-actions';
      actions.append(
        button(comment.resolved ? 'Reopen' : 'Resolve', () => call({
          type: 'set-resolved',
          threadId: comment.id,
          resolved: !comment.resolved,
        })),
        button('Go to source', () => call({ type: 'navigate', threadId: comment.id })),
        button('Delete thread', async () => {
          if (await confirmAction('Delete this comment thread and its replies?', 'Delete')) {
            call({ type: 'delete-thread', threadId: comment.id });
          }
        }, 'danger'),
      );
      if ((comment.trackedChanges || []).length > 1) {
        actions.append(button('Merge changes', async () => {
          if (await confirmAction('Merge consecutive tracked changes?', 'Merge')) {
            call({ type: 'merge-tracked-changes', threadId: comment.id });
          }
        }));
      }
      const replyRow = document.createElement('div');
      replyRow.className = 'collab-comments-reply-row';
      const reply = document.createElement('input');
      reply.placeholder = 'Reply…';
      reply.value = replyDrafts.get(comment.id) || '';
      reply.addEventListener('input', () => {
        if (reply.value) replyDrafts.set(comment.id, reply.value);
        else replyDrafts.delete(comment.id);
      });
      const send = button('Reply', async () => {
        const draft = reply.value;
        if (!draft.trim()) return;
        // Clear the draft first so the rebuilt tray shows an empty box; put
        // it back if VS Code refused the reply and nothing new was typed.
        replyDrafts.delete(comment.id);
        const sent = await call({ type: 'reply', threadId: comment.id, author: state.author || 'Anonymous', text: draft.trim() });
        if (!sent && !replyDrafts.has(comment.id)) {
          replyDrafts.set(comment.id, draft);
          render();
        }
      });
      reply.addEventListener('keydown', event => {
        if (event.key === 'Enter') send.click();
      });
      replyRow.append(reply, send);
      card.append(actions, replyRow);
      for (const [index, item] of (comment.replies || []).entries()) {
        const entry = repliesBox?.children[index];
        entry?.append(button('Delete', async () => {
          if (await confirmAction('Delete this reply?', 'Delete')) {
            call({ type: 'delete-reply', threadId: comment.id, replyId: item.id });
          }
        }, 'collab-comments-link danger'));
      }
    };

    // ---- Tray column -------------------------------------------------------

    // The tray gets a column of its own at the right of the window: the body
    // is padded by the tray's width so the page (text, and Quarto's table of
    // contents) lays itself out in the rest. When the page cannot shrink
    // enough to leave room for even a narrow tray, the cards are stacked
    // under the document instead.
    const MIN_TRAY_WIDTH = 240;
    const MAX_TRAY_WIDTH = 336;
    const TRAY_GAP = 16;
    const ownUi = `${uiSelector}, dialog, script, style`;

    // Right edge of the page's own content, as laid out now.
    const contentRight = () => {
      const candidates = new Set([...document.body.children, ...root.children]);
      if (root.parentElement) for (const child of root.parentElement.children) candidates.add(child);
      for (const toc of document.querySelectorAll('#TOC, #quarto-margin-sidebar')) candidates.add(toc);
      let right = 0;
      for (const element of candidates) {
        if (element.matches(ownUi)) continue;
        const style = getComputedStyle(element);
        if (style.position === 'fixed' || style.display === 'none') continue;
        const box = element.getBoundingClientRect();
        if (box.width > 0) right = Math.max(right, box.right);
      }
      return right;
    };

    const placeTray = hasCards => {
      const html = document.documentElement;
      html.classList.remove('collab-comments-side', 'collab-comments-stacked');
      if (!hasCards) return;
      const viewport = html.clientWidth;
      let width = Math.round(Math.min(MAX_TRAY_WIDTH, Math.max(MIN_TRAY_WIDTH, viewport * 0.28)));
      html.style.setProperty('--collab-comments-tray-width', `${width}px`);
      html.classList.add('collab-comments-side');
      const overflow = contentRight() - (viewport - width - 2 * TRAY_GAP);
      if (overflow > 0) width -= Math.ceil(overflow);
      if (width < MIN_TRAY_WIDTH) {
        html.classList.replace('collab-comments-side', 'collab-comments-stacked');
        return;
      }
      html.style.setProperty('--collab-comments-tray-width', `${width}px`);
    };

    // Place each card level with its text, pushing cards down so none overlap.
    const layout = (cards, unplaced) => {
      cancelAnimationFrame(layoutFrame);
      layoutFrame = requestAnimationFrame(() => {
        let bottom = 0;
        const top = item => item.target.getBoundingClientRect().top;
        for (const item of cards.sort((a, b) => top(a) - top(b))) {
          const cardTop = Math.max(window.scrollY + top(item), bottom + 8);
          item.card.style.top = `${cardTop}px`;
          bottom = cardTop + item.card.offsetHeight;
        }
        let end = bottom;
        if (unplaced) {
          unplaced.style.top = `${bottom + 16}px`;
          end = bottom + 16 + unplaced.offsetHeight;
        }
        // Let the page scroll far enough for the last card to clear the bar.
        tray.style.minHeight = barSpace ? `${end + barSpace}px` : '';
      });
    };

    // ---- Reviewer mode -----------------------------------------------------

    // Reviewer mode (exported review copies only): a reader's comments, replies
    // and suggested edits are kept in this browser and downloaded as a file the
    // author imports. Nothing here is ever sent anywhere.
    const reviewing = Boolean(cfg.export && cfg.review && typeof cfg.review.id === 'string' && /^[a-f0-9]{40}$/.test(cfg.review.id));
    const MAX_FEEDBACK_TEXT = 32000;

    const validSelection = value => value
      && typeof value.text === 'string'
      && value.text.trim()
      && typeof value.before === 'string'
      && typeof value.after === 'string';

    const validItem = item => item && typeof item.id === 'string' && typeof item.timestamp === 'string' && (
      (item.type === 'comment' && validSelection(item.selection) && typeof item.text === 'string')
      || (item.type === 'suggestion' && validSelection(item.selection) && typeof item.newText === 'string' && typeof item.text === 'string')
      || (item.type === 'reply' && typeof item.threadId === 'string' && typeof item.text === 'string'));

    const feedbackKey = reviewing ? `collab-comments-feedback:${cfg.review.id}` : '';
    let feedback = { reviewer: '', items: [], downloaded: true };
    let storageWorks = false;
    if (reviewing) {
      try {
        const saved = JSON.parse(window.localStorage.getItem(feedbackKey) || 'null');
        if (saved && Array.isArray(saved.items)) {
          feedback = {
            reviewer: typeof saved.reviewer === 'string' ? saved.reviewer : '',
            items: saved.items.filter(validItem),
            downloaded: saved.downloaded !== false,
          };
        }
        storageWorks = true;
      } catch {
        storageWorks = false;
      }
    }

    const newId = () => (window.crypto?.randomUUID
      ? window.crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`);

    const saveFeedback = () => {
      if (!storageWorks) return;
      try {
        window.localStorage.setItem(feedbackKey, JSON.stringify(feedback));
      } catch {
        storageWorks = false;
      }
    };

    const changeFeedback = change => {
      change();
      feedback.downloaded = false;
      saveFeedback();
      render();
    };

    // Bring a card into view once layout has placed it.
    const revealAfterLayout = id => requestAnimationFrame(() => revealCard(id));

    const addFeedback = item => {
      const id = newId();
      changeFeedback(() => {
        feedback.items.push({ id, timestamp: new Date().toISOString(), ...item });
      });
      revealAfterLayout(item.type === 'reply' ? item.threadId : id);
    };

    // Change the text of one of the reviewer's own items; its id, selection
    // (or thread) and timestamp stay as they were.
    const editFeedback = (id, changes) => {
      changeFeedback(() => {
        const item = feedback.items.find(entry => entry.id === id);
        if (item) Object.assign(item, changes);
      });
      revealAfterLayout(feedback.items.find(entry => entry.id === id)?.threadId || id);
    };

    const removeFeedback = id => changeFeedback(() => {
      feedback.items = feedback.items.filter(item => item.id !== id);
    });

    const slug = value => (value || '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 40);

    const downloadFeedback = () => {
      const file = {
        format: 'collab-comments-feedback',
        version: 1,
        review: { id: cfg.review.id, title: cfg.review.title || '' },
        reviewer: feedback.reviewer,
        exportedAt: new Date().toISOString(),
        items: feedback.items,
      };
      const name = ['feedback', slug(cfg.review.title), slug(feedback.reviewer)].filter(Boolean).join('-') + '.json';
      const link = document.createElement('a');
      link.href = URL.createObjectURL(new Blob([JSON.stringify(file, null, 2)], { type: 'application/json' }));
      link.download = name;
      document.body.append(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(link.href), 1000);
      feedback.downloaded = true;
      saveFeedback();
      render();
    };

    // The dialog for a new comment, suggestion or reply, or (given `existing`,
    // one of the reviewer's own items) for editing one. For a reply,
    // `selected` is { threadId, text: the thread's selected text }.
    const feedbackModal = (kind, selected, existing) => {
      const box = document.createElement('dialog');
      box.className = 'collab-comments-modal';
      const author = document.createElement('input');
      author.value = feedback.reviewer;
      author.placeholder = 'Your name';
      author.maxLength = 200;
      const replacement = document.createElement('textarea');
      replacement.rows = 3;
      replacement.value = existing ? existing.newText : selected?.text || '';
      replacement.maxLength = MAX_FEEDBACK_TEXT;
      const body = document.createElement('textarea');
      body.rows = kind === 'suggestion' ? 2 : 4;
      body.maxLength = MAX_FEEDBACK_TEXT;
      body.value = existing?.text || '';
      body.placeholder = kind === 'suggestion' ? 'Why? (optional)' : kind === 'reply' ? 'Reply…' : 'Add a comment…';

      const save = () => {
        const name = author.value.trim();
        const value = body.value.trim();
        const newText = replacement.value.replace(/\s+/g, ' ').trim();
        if (!name) {
          author.focus();
          return;
        }
        if (kind === 'suggestion' && newText === selected.text.replace(/\s+/g, ' ').trim()) {
          replacement.focus();
          return;
        }
        if (kind !== 'suggestion' && !value) {
          body.focus();
          return;
        }
        feedback.reviewer = name;
        if (existing) editFeedback(existing.id, kind === 'suggestion' ? { newText, text: value } : { text: value });
        else if (kind === 'suggestion') addFeedback({ type: 'suggestion', selection: selected, newText, text: value });
        else if (kind === 'reply') addFeedback({ type: 'reply', threadId: selected.threadId, text: value });
        else addFeedback({ type: 'comment', selection: selected, text: value });
        box.close();
      };

      const footer = document.createElement('div');
      footer.className = 'collab-comments-modal-footer';
      const newLabel = kind === 'suggestion' ? 'Suggest' : kind === 'reply' ? 'Reply' : 'Comment';
      footer.append(button('Cancel', () => box.close(), 'ghost'), button(existing ? 'Save' : newLabel, save));
      const newTitle = kind === 'suggestion' ? 'Suggest a change' : kind === 'reply' ? 'Reply' : 'New comment';
      const editTitle = kind === 'suggestion' ? 'Edit suggestion' : kind === 'reply' ? 'Edit reply' : 'Edit comment';
      const title = existing ? editTitle : newTitle;
      box.append(text('h3', title));
      const quote = selectionQuote(selected?.text);
      if (quote) box.append(quote);
      box.append(author);
      if (kind === 'suggestion') {
        box.append(text('label', 'Replace the selected text with:', 'collab-comments-modal-label'), replacement);
      }
      box.append(body, footer);
      box.addEventListener('close', () => box.remove());
      document.body.append(box);
      box.showModal();
      if (!author.value) author.focus();
      else if (kind === 'suggestion') replacement.focus();
      else body.focus();
    };

    const pendingLabel = () => text(
      'span',
      feedback.downloaded ? 'Your feedback' : 'Your feedback · not downloaded yet',
      'collab-comments-pending-label',
    );

    const pendingReply = (item, threadText) => {
      const entry = document.createElement('div');
      entry.className = 'collab-comments-reply collab-comments-mine';
      entry.append(avatar(feedback.reviewer));
      const bodyBox = document.createElement('div');
      bodyBox.className = 'collab-comments-reply-body';
      bodyBox.append(meta(feedback.reviewer || 'You', item.timestamp), pendingLabel(), text('p', item.text));
      bodyBox.append(
        button('Edit', () => feedbackModal('reply', { threadId: item.threadId, text: threadText }, item), 'collab-comments-link'),
        button('Delete', () => removeFeedback(item.id), 'collab-comments-link danger'),
      );
      entry.append(bodyBox);
      return entry;
    };

    const changeDiff = (removed, added) => {
      const diff = document.createElement('pre');
      diff.className = 'collab-comments-change';
      diff.append(text('span', `− ${removed}`, 'del'), '\n', text('span', `+ ${added}`, 'add'));
      return diff;
    };

    const feedbackCard = item => {
      const card = document.createElement('section');
      card.className = 'collab-comments-card collab-comments-mine';
      card.dataset.commentId = item.id;
      card.append(head(feedback.reviewer || 'You', item.timestamp), pendingLabel());
      if (item.type === 'suggestion') {
        card.append(changeDiff(item.selection.text, item.newText || '(delete)'));
        if (item.text) card.append(text('p', item.text, 'collab-comments-body'));
      } else {
        card.append(text('p', item.text, 'collab-comments-body'));
      }
      const actions = document.createElement('div');
      actions.className = 'collab-comments-actions';
      actions.append(
        button('Edit', () => feedbackModal(item.type, item.selection, item)),
        button('Delete', () => removeFeedback(item.id), 'danger'),
      );
      card.append(actions);
      return card;
    };

    const feedbackBar = () => {
      document.getElementById('collab-comments-feedback-bar')?.remove();
      const bar = document.createElement('div');
      bar.id = 'collab-comments-feedback-bar';
      bar.setAttribute('role', 'region');
      bar.setAttribute('aria-label', 'Your feedback');
      const count = feedback.items.length;
      const summary = count
        ? `Your feedback: ${count} item${count === 1 ? '' : 's'}${feedback.downloaded ? ' (downloaded)' : ''}`
        : 'Select text to comment or suggest a change.';
      bar.append(text('span', summary, 'collab-comments-feedback-count'));
      if (count) bar.append(button('Download my feedback', downloadFeedback));
      if (!storageWorks) {
        bar.append(text('span', 'This browser will not keep your feedback if you close the page: download it first.', 'collab-comments-feedback-warning'));
      }
      document.body.append(bar);
      barSpace = bar.offsetHeight + 24;
      document.documentElement.style.setProperty('--collab-comments-bar-space', `${barSpace}px`);
      document.documentElement.classList.add('collab-comments-reviewing');
    };

    let selectionTools;

    const hideSelectionTools = () => {
      selectionTools?.remove();
      selectionTools = undefined;
    };

    // A small toolbar under a selection, in live preview and reviewer mode.
    const showSelectionTools = () => {
      hideSelectionTools();
      if (!reviewing && !live()) return;
      const result = selectedContext();
      if (result.kind === 'none') return;
      // Reviewers have nothing to fix about a selection that cannot be
      // commented on; in live preview the author is told why.
      if (result.kind === 'invalid' && !live()) return;
      const rect = window.getSelection().getRangeAt(0).getBoundingClientRect();
      const selected = result.value;
      selectionTools = document.createElement('div');
      selectionTools.className = 'collab-comments-selection-tools';
      if (result.kind === 'invalid') {
        selectionTools.append(text('span', 'This selection cannot be matched to saved QMD text.', 'collab-comments-selection-note'));
      } else if (live()) {
        selectionTools.append(
          button('Comment', () => {
            hideSelectionTools();
            modal(selected);
          }),
          button('Suggest a change', () => {
            hideSelectionTools();
            modal(selected, 'suggestion');
          }),
        );
      } else {
        selectionTools.append(
          button('Comment', () => {
            hideSelectionTools();
            feedbackModal('comment', selected);
          }),
          button('Suggest a change', () => {
            hideSelectionTools();
            feedbackModal('suggestion', selected);
          }),
        );
      }
      selectionTools.style.cssText = `left:${Math.max(8, rect.left + window.scrollX)}px;top:${rect.bottom + window.scrollY + 6}px`;
      selectionTools.addEventListener('mousedown', event => event.preventDefault());
      document.body.append(selectionTools);
    };

    // ---- Review copy banner ------------------------------------------------

    // A short banner for people reading an exported review copy. It sits outside
    // the document root so it never affects anchoring.
    let noteDismissed = false;

    const noteMessage = (placedCount, unplacedCount) => {
      const total = placedCount + unplacedCount;
      let message = total === 0 ? 'This copy has no comments.' : `This copy has ${total} comment${total === 1 ? '' : 's'}.`;
      if (placedCount > 0) message += ' Click highlighted text to read its comment.';
      if (unplacedCount > 0) {
        const subject = unplacedCount === 1 ? 'One comment is' : `${unplacedCount} comments are`;
        const refers = unplacedCount === 1 ? 'it refers' : 'they refer';
        message += ` ${subject} listed at the end because the text ${refers} to could not be found.`;
      }
      if (reviewing) {
        message += ' To comment or suggest a change, select some text. Your feedback stays in this browser until you click Download my feedback and send the file to the author.';
      }
      return message;
    };

    const note = (placedCount, unplacedCount) => {
      document.getElementById('collab-comments-note')?.remove();
      if (noteDismissed) return;
      const banner = document.createElement('div');
      banner.id = 'collab-comments-note';
      banner.setAttribute('role', 'note');
      banner.append(text('strong', 'Review copy. '), noteMessage(placedCount, unplacedCount));
      const close = button('Dismiss', () => {
        noteDismissed = true;
        banner.remove();
        render();
      }, 'collab-comments-note-close');
      close.setAttribute('aria-label', 'Dismiss this note');
      banner.append(close);
      if (root === document.body) document.body.prepend(banner);
      else root.parentNode.insertBefore(banner, root);
    };

    // ---- Linking cards and their text --------------------------------------

    // Cards are focusable. A focused card's text gets a stronger highlight;
    // clicking a card (or Enter on it) also scrolls its text into view, and
    // Previous/Next (or the arrow keys) move between comments in text order.
    let cardOrder = [];

    const emphasise = id => {
      if (!window.Highlight || typeof CSS === 'undefined' || !CSS.highlights) return;
      const range = commentRanges.get(id);
      if (range) CSS.highlights.set('collab-comments-focus', new Highlight(range));
      else CSS.highlights.delete('collab-comments-focus');
    };

    const clearEmphasis = () => {
      if (typeof CSS !== 'undefined' && CSS.highlights) CSS.highlights.delete('collab-comments-focus');
    };

    const scrollToText = id => {
      const range = commentRanges.get(id);
      if (!range) return;
      const box = range.getBoundingClientRect();
      if (box.top >= 16 && box.bottom <= window.innerHeight - barSpace - 16) return;
      window.scrollTo({ top: window.scrollY + box.top - window.innerHeight / 3, behavior: 'smooth' });
    };

    const cardFor = id => tray.querySelector(`.collab-comments-card[data-comment-id="${CSS.escape(id)}"]`);

    const focusSibling = (id, step) => {
      const next = cardOrder[cardOrder.indexOf(id) + step];
      if (next) cardFor(next)?.focus();
    };

    const cardNav = id => {
      const nav = document.createElement('div');
      nav.className = 'collab-comments-card-nav';
      const index = cardOrder.indexOf(id);
      const previous = button('\u2191', () => focusSibling(id, -1));
      previous.setAttribute('aria-label', 'Previous comment');
      previous.title = 'Previous comment';
      previous.disabled = index <= 0;
      const next = button('\u2193', () => focusSibling(id, 1));
      next.setAttribute('aria-label', 'Next comment');
      next.title = 'Next comment';
      next.disabled = index < 0 || index >= cardOrder.length - 1;
      nav.append(previous, next);
      return nav;
    };

    const linkCard = card => {
      const id = card.dataset.commentId;
      const author = card.querySelector('.collab-comments-author')?.textContent || 'Unknown';
      card.tabIndex = 0;
      card.setAttribute('aria-label', `Comment by ${author}`);
      card.setAttribute('aria-keyshortcuts', 'ArrowUp ArrowDown Enter');
      card.prepend(cardNav(id));
      card.addEventListener('focusin', () => emphasise(id));
      card.addEventListener('focusout', event => {
        if (!card.contains(event.relatedTarget)) clearEmphasis();
      });
      card.addEventListener('click', event => {
        if (event.target.closest('button, input, textarea, a')) return;
        card.focus({ preventScroll: true });
        scrollToText(id);
      });
      card.addEventListener('keydown', event => {
        if (event.target !== card) return;
        if (event.key === 'Enter' || event.key === ' ') scrollToText(id);
        else if (event.key === 'ArrowDown') focusSibling(id, 1);
        else if (event.key === 'ArrowUp') focusSibling(id, -1);
        else return;
        event.preventDefault();
      });
    };

    // ---- Rendering the tray ------------------------------------------------

    const replyEntry = reply => {
      const entry = document.createElement('div');
      entry.className = 'collab-comments-reply';
      entry.append(avatar(reply.author));
      const bodyBox = document.createElement('div');
      bodyBox.className = 'collab-comments-reply-body';
      bodyBox.append(meta(reply.author, reply.timestamp), text('p', reply.text || ''));
      entry.append(bodyBox);
      return entry;
    };

    const commentCard = comment => {
      const card = document.createElement('section');
      card.className = `collab-comments-card${comment.resolved ? ' resolved' : ''}`;
      card.dataset.commentId = comment.id;
      card.append(head(comment.author, comment.timestamp));
      const suggestion = comment.suggestion;
      if (suggestion && typeof suggestion.previousText === 'string' && typeof suggestion.newText === 'string') {
        // The thread's text starts with a one-line summary of the change,
        // shown here as the diff; what follows is the suggester's reason.
        const reason = (comment.text || '').startsWith('Suggested change:')
          ? (comment.text || '').split('\n\n').slice(1).join('\n\n')
          : comment.text;
        card.append(
          text('p', 'Suggested edit', 'collab-comments-suggestion-label'),
          changeDiff(suggestion.previousText, suggestion.newText || '(delete)'),
        );
        if (reason) card.append(text('p', reason, 'collab-comments-body'));
      } else {
        card.append(text('p', comment.text, 'collab-comments-body'));
      }
      for (const change of Array.isArray(comment.trackedChanges) ? comment.trackedChanges : []) {
        card.append(changeDiff(change.previousText || '(empty)', change.newText || '(empty)'));
      }
      const repliesBox = document.createElement('div');
      repliesBox.className = 'collab-comments-replies';
      for (const reply of Array.isArray(comment.replies) ? comment.replies : []) {
        repliesBox.append(replyEntry(reply));
      }
      if (reviewing) {
        const mine = feedback.items.filter(entry => entry.type === 'reply' && entry.threadId === comment.id);
        for (const item of mine) repliesBox.append(pendingReply(item, comment.selectedText));
      }
      if (repliesBox.children.length) card.append(repliesBox);
      controls(card, comment, repliesBox);
      if (reviewing) {
        const actions = document.createElement('div');
        actions.className = 'collab-comments-actions';
        actions.append(button('Reply', () => feedbackModal('reply', { threadId: comment.id, text: comment.selectedText })));
        card.append(actions);
      }
      return card;
    };

    const unplacedList = () => {
      const unplaced = document.createElement('section');
      unplaced.className = 'collab-comments-unplaced-list';
      unplaced.append(
        text('h3', 'Comments not shown in the text'),
        text('p', 'The text these comments refer to could not be found in this page.', 'collab-comments-unplaced-note'),
      );
      return unplaced;
    };

    const render = () => {
      const focus = savedFocus();
      tray.replaceChildren();
      const placed = document.createElement('div');
      const unplaced = unplacedList();
      const cards = [];
      const activeRanges = [];
      const resolvedRanges = [];
      const mineRanges = [];
      commentRanges.clear();

      for (const comment of state.comments.filter(item => cfg.showResolved || !item.resolved)) {
        const card = commentCard(comment);
        const target = anchor(comment);
        if (target) {
          placed.append(card);
          cards.push({ card, target });
          commentRanges.set(comment.id, target);
          (comment.resolved ? resolvedRanges : activeRanges).push(target);
        } else {
          card.classList.add('collab-comments-unplaced');
          const line = Number.isInteger(comment.range?.start?.line) ? comment.range.start.line + 1 : '?';
          card.append(text('small', `Source line ${line}`, 'collab-comments-source-line'));
          unplaced.append(card);
        }
      }

      if (reviewing) {
        for (const item of feedback.items) {
          if (item.type === 'reply') continue;
          const card = feedbackCard(item);
          const target = anchor({
            selectedText: item.selection.text,
            contextBefore: item.selection.before,
            contextAfter: item.selection.after,
          });
          if (target) {
            placed.append(card);
            cards.push({ card, target });
            commentRanges.set(item.id, target);
            mineRanges.push(target);
          } else {
            card.classList.add('collab-comments-unplaced');
            unplaced.append(card);
          }
        }
      }

      // Cards placed beside their text come in text order, then the others.
      const inTextOrder = (a, b) => a.target.compareBoundaryPoints(Range.START_TO_START, b.target);
      cards.sort(inTextOrder);
      placed.append(...cards.map(item => item.card));
      const allCards = [...cards.map(item => item.card), ...unplaced.querySelectorAll('.collab-comments-card')];
      cardOrder = allCards.map(card => card.dataset.commentId);
      for (const card of allCards) linkCard(card);

      tray.append(placed);
      // The list always holds a heading and a note; show it only with cards.
      const showUnplaced = unplaced.children.length > 2;
      if (showUnplaced) tray.append(unplaced);
      if (cfg.reviewerNote && !live()) {
        const unplacedCount = unplaced.querySelectorAll('.collab-comments-card:not(.collab-comments-mine)').length;
        note(cards.length - mineRanges.length, unplacedCount);
      }
      restoreFocus(focus);
      placeTray(cards.length > 0 || showUnplaced);
      layout(cards, showUnplaced ? unplaced : undefined);
      paintHighlights(activeRanges, resolvedRanges, mineRanges);
      if (reviewing) feedbackBar();
    };

    // ---- Live preview: state polling and bootstrap -------------------------

    const refresh = async () => {
      if (!live() || document.hidden || refreshing) return;
      refreshing = true;
      try {
        const headers = { Authorization: `Bearer ${bridge.token}` };
        if (state.etag) headers['If-None-Match'] = state.etag;
        const response = await fetch(`${bridge.endpoint}/v1/state?filePath=${encodeURIComponent(bridge.filePath)}`, { headers });
        if (response.status === 200) {
          state = await response.json();
          render();
        } else if (response.status === 401) {
          const inputFile = bridge.filePath;
          bridge = undefined;
          await bootstrap(inputFile);
        }
      } catch {
        // Bridge closures are expected when VS Code exits.
      } finally {
        refreshing = false;
      }
    };

    const bootstrap = async inputFile => {
      if (!cfg.bridge?.endpoint || !inputFile || bridge) return;
      try {
        const response = await fetch(`${cfg.bridge.endpoint}/v1/bootstrap`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ inputFile, key: cfg.bridge.key }),
        });
        const value = await response.json();
        if (response.ok && value.token) {
          bridge = { endpoint: cfg.bridge.endpoint, token: value.token, filePath: inputFile };
        }
      } catch {
        // A normal static render has no preview bridge.
      }
    };

    bootstrapPreview = bootstrap;
    const previewInput = pendingPreviewInput || window.QuartoPreview?.getOptions?.()?.inputFile;
    if (previewInput) bootstrap(previewInput);

    // ---- Event wiring ------------------------------------------------------

    // Clicking inside highlighted text reveals that comment's card.
    const revealClickedComment = event => {
      const caret = caretAt(event.clientX, event.clientY);
      if (!caret) return;
      for (const [id, range] of commentRanges) {
        try {
          if (caret.compareBoundaryPoints(Range.START_TO_START, range) < 0) continue;
          if (caret.compareBoundaryPoints(Range.END_TO_END, range) > 0) continue;
        } catch {
          continue;
        }
        revealCard(id);
        break;
      }
    };

    document.addEventListener('click', revealClickedComment);
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) refresh();
    });
    root.addEventListener('mouseup', () => window.setTimeout(showSelectionTools, 0));
    root.addEventListener('keyup', event => {
      if (event.shiftKey) showSelectionTools();
    });
    document.addEventListener('mousedown', event => {
      if (!event.target.closest?.('.collab-comments-selection-tools')) hideSelectionTools();
    });
    if (reviewing) {
      window.addEventListener('beforeunload', event => {
        if (feedback.items.length && !feedback.downloaded) {
          event.preventDefault();
          event.returnValue = '';
        }
      });
    }
    let resizeTimer = 0;
    window.addEventListener('resize', () => {
      window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(render, 150);
    });
    render();
    window.setInterval(refresh, 2000);
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initialize, { once: true });
  } else {
    initialize();
  }
})();
