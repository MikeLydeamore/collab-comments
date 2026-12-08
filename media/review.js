(() => {
  'use strict';

  const vscode = acquireVsCodeApi();
  let state = { file: null, showResolved: false, comments: [] };
  let activeCommentId = null;
  // The thread the cursor is in (or was clicked), which keeps its card level with its text.
  let pivotId = null;
  // Line geometry from the host; null falls back to a plain stacked list.
  let geometry = null;
  let topRow = 0;
  let scrollFrame = 0;
  // While the reader scrolls the panel itself, the editor follows the panel instead.
  let userScrollUntil = 0;
  let pointerHeld = false;
  let revealFrame = 0;

  const CARD_GAP = 8;
  const USER_SCROLL_MS = 300;

  const palette = ['#0f6cbd', '#5c2e91', '#038387', '#c239b3', '#ca5010', '#107c10', '#8a6116', '#744da9'];

  const el = (tag, className, value) => {
    const item = document.createElement(tag);
    if (className) item.className = className;
    if (value !== undefined) item.textContent = value;
    return item;
  };

  const initials = name => (name || '?').trim().split(/\s+/).slice(0, 2)
    .map(part => part[0] || '').join('').toUpperCase() || '?';

  const avatar = name => {
    const seed = [...(name || '?')].reduce((sum, char) => sum + char.charCodeAt(0), 0);
    const item = el('span', 'collab-comments-avatar', initials(name));
    item.setAttribute('aria-hidden', 'true');
    item.style.background = palette[seed % palette.length];
    return item;
  };

  const formatTime = value => {
    const date = value ? new Date(value) : null;
    return date && !Number.isNaN(date.getTime())
      ? date.toLocaleString(undefined, {
        day: 'numeric', month: 'short', year: 'numeric',
        hour: '2-digit', minute: '2-digit'
      })
      : 'unknown time';
  };

  const meta = (name, timestamp) => {
    const box = el('div', 'collab-comments-meta');
    box.append(
      el('span', 'collab-comments-author', name || 'Unknown'),
      el('span', 'collab-comments-time', formatTime(timestamp))
    );
    return box;
  };

  const head = (name, timestamp) => {
    const header = el('header', 'collab-comments-head');
    header.append(avatar(name), meta(name, timestamp));
    return header;
  };

  const actionButton = (label, handler, className) => {
    const item = el('button', className, label);
    item.type = 'button';
    item.addEventListener('click', handler);
    return item;
  };

  const post = message => vscode.postMessage(message);

  const diffBlock = change => {
    const pre = el('pre', 'collab-comments-change');
    pre.append(
      el('span', 'del', `− ${change.previousText || '(empty)'}`),
      '\n',
      el('span', 'add', `+ ${change.newText || '(empty)'}`)
    );
    return pre;
  };

  const replyEntry = (reply, commentId) => {
    const entry = el('div', 'collab-comments-reply');
    entry.append(avatar(reply.author));
    const bodyBox = el('div', 'collab-comments-reply-body');
    bodyBox.append(meta(reply.author, reply.timestamp), el('p', null, reply.text || ''));
    bodyBox.append(actionButton('Delete',
      () => post({ type: 'delete-reply', commentId, replyId: reply.id }),
      'collab-comments-link danger'));
    entry.append(bodyBox);
    return entry;
  };

  const activity = comment => {
    const items = [
      ...comment.replies.map(reply => ({
        timestamp: reply.timestamp,
        render: () => replyEntry(reply, comment.id)
      })),
      ...comment.trackedChanges.map(change => ({
        timestamp: change.timestamp,
        render: () => diffBlock(change)
      }))
    ].sort((left, right) => left.timestamp.localeCompare(right.timestamp));
    return items.map(item => item.render());
  };

  const buildCard = comment => {
    const card = el('section', `collab-comments-card${comment.resolved ? ' resolved' : ''}`);
    card.dataset.commentId = comment.id;
    card.dataset.line = String(comment.range.start.line);
    card.append(head(comment.author, comment.timestamp));
    if (comment.suggestion) {
      card.append(el('p', 'collab-comments-suggestion-label', 'Suggested edit'), diffBlock(comment.suggestion));
    } else {
      card.append(el('p', 'collab-comments-body', comment.text));
    }

    const repliesBox = el('div', 'collab-comments-replies');
    for (const item of activity(comment)) {
      repliesBox.append(item);
    }
    if (repliesBox.children.length) {
      card.append(repliesBox);
    }

    const actions = el('div', 'collab-comments-actions');
    if (comment.suggestion && !comment.resolved) {
      actions.append(actionButton('Apply', () => post({ type: 'apply-suggestion', commentId: comment.id }), 'primary'));
    }
    actions.append(actionButton(comment.resolved ? 'Reopen' : 'Resolve',
      () => post({ type: 'resolve', commentId: comment.id, resolved: !comment.resolved })));
    actions.append(actionButton('Go to source', () => post({ type: 'navigate', commentId: comment.id })));
    if (comment.trackedChanges.length > 1) {
      actions.append(actionButton('Merge changes', () => post({ type: 'merge-tracked-changes', commentId: comment.id })));
    }
    actions.append(actionButton('Delete thread', () => post({ type: 'delete-thread', commentId: comment.id }), 'danger'));
    card.append(actions);

    const replyRow = el('div', 'collab-comments-reply-row');
    const reply = el('input');
    reply.placeholder = 'Reply…';
    const send = actionButton('Reply', () => {
      const text = reply.value.trim();
      if (text) {
        post({ type: 'reply', commentId: comment.id, text });
      }
    });
    reply.addEventListener('keydown', event => {
      if (event.key === 'Enter') send.click();
    });
    replyRow.append(reply, send);
    card.append(replyRow);

    card.addEventListener('click', event => {
      if (event.target.closest('button, input, textarea')) {
        return;
      }
      post({ type: 'navigate', commentId: comment.id });
    });

    return card;
  };

  const scroller = () => document.getElementById('cards');

  const rowY = row => row * geometry.lineHeight;

  const totalRows = () => geometry.rowOffsets[geometry.rowOffsets.length - 1];

  const cardAnchor = card => {
    const anchor = geometry.anchors[card.dataset.commentId];
    if (anchor !== undefined) {
      return rowY(anchor);
    }
    const rows = geometry.rowOffsets;
    return rowY(rows[Math.min(Number(card.dataset.line), rows.length - 1)]);
  };

  // The line and wrapped row within it at a panel scroll position.
  const positionAtY = y => {
    const rows = geometry.rowOffsets;
    const row = Math.max(0, Math.floor(y / geometry.lineHeight));
    let low = 0;
    let high = rows.length - 2;
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      if (rows[middle] <= row) {
        low = middle;
      } else {
        high = middle - 1;
      }
    }
    const line = Math.max(0, low);
    return { line, row: Math.max(0, row - rows[line]) };
  };

  // Word-style margin: cards sit level with their text and are pushed apart
  // where they would overlap, keeping the pivot card exactly on its line.
  const stackCards = (items, pivot) => {
    const tops = items.map(item => item.anchor);
    const pushDown = from => {
      for (let index = Math.max(1, from); index < items.length; index++) {
        const previous = tops[index - 1] + items[index - 1].height + CARD_GAP;
        tops[index] = Math.max(items[index].anchor, previous);
      }
    };
    if (pivot < 0) {
      pushDown(1);
      return tops;
    }
    pushDown(pivot + 1);
    for (let index = pivot - 1; index >= 0; index--) {
      tops[index] = Math.min(items[index].anchor, tops[index + 1] - CARD_GAP - items[index].height);
    }
    if (items.length && tops[0] < 0) {
      tops[0] = items[0].anchor;
      pushDown(1);
    }
    return tops;
  };

  const layout = () => {
    const host = scroller();
    const track = host && host.querySelector('.panel-track');
    if (!track) {
      return;
    }
    const cards = [...track.querySelectorAll('.collab-comments-card')];
    track.classList.toggle('anchored', Boolean(geometry));
    if (!geometry) {
      track.style.height = '';
      for (const card of cards) card.style.top = '';
      return;
    }
    const items = cards.map(card => ({
      card,
      anchor: cardAnchor(card),
      height: card.offsetHeight
    }));
    const pivot = items.findIndex(item => item.card.dataset.commentId === pivotId);
    const tops = stackCards(items, pivot);
    items.forEach((item, index) => {
      item.card.style.top = `${tops[index]}px`;
    });
    const last = items.length ? tops[items.length - 1] + items[items.length - 1].height : 0;
    // Like the editor, allow scrolling until the last line reaches the top.
    const documentHeight = rowY(totalRows()) + Math.max(0, host.clientHeight - geometry.lineHeight);
    track.style.height = `${Math.max(documentHeight, last + CARD_GAP)}px`;
  };

  const userScrolling = () => pointerHeld || Date.now() < userScrollUntil;

  // Eases toward the editor's position so row-by-row updates scroll smoothly;
  // large jumps (navigation, file switches) land at once.
  const stepScroll = () => {
    scrollFrame = 0;
    const host = scroller();
    if (!host || !geometry || userScrolling()) {
      return;
    }
    const target = Math.min(rowY(topRow), host.scrollHeight - host.clientHeight);
    const distance = target - host.scrollTop;
    if (Math.abs(distance) < 1 || Math.abs(distance) > host.clientHeight) {
      host.scrollTop = target;
      return;
    }
    host.scrollTop += distance * 0.35;
    scrollFrame = requestAnimationFrame(stepScroll);
  };

  const followEditor = (animate = true) => {
    if (!animate) {
      cancelAnimationFrame(scrollFrame);
      scrollFrame = 0;
      const host = scroller();
      if (host && geometry && !userScrolling()) {
        host.scrollTop = rowY(topRow);
      }
      return;
    }
    if (!scrollFrame) {
      scrollFrame = requestAnimationFrame(stepScroll);
    }
  };

  const markUserScroll = () => {
    userScrollUntil = Date.now() + USER_SCROLL_MS;
  };

  const onPanelScroll = () => {
    if (!geometry || !userScrolling()) {
      return;
    }
    markUserScroll();
    if (!revealFrame) {
      revealFrame = requestAnimationFrame(() => {
        revealFrame = 0;
        const host = scroller();
        if (host && geometry) {
          const position = positionAtY(host.scrollTop);
          topRow = geometry.rowOffsets[position.line] + position.row;
          post({ type: 'reveal-line', line: position.line, row: position.row });
        }
      });
    }
  };

  const watchScroller = host => {
    host.addEventListener('wheel', markUserScroll, { passive: true });
    host.addEventListener('touchmove', markUserScroll, { passive: true });
    host.addEventListener('keydown', event => {
      if (!event.target.closest('input, textarea')) markUserScroll();
    });
    // A press on the scroller itself (not a card) is a scrollbar drag.
    host.addEventListener('pointerdown', event => {
      if (event.target === host) pointerHeld = true;
    });
    host.addEventListener('scroll', onPanelScroll, { passive: true });
  };

  window.addEventListener('pointerup', () => {
    pointerHeld = false;
  });

  const render = () => {
    const app = document.getElementById('app');
    const previousScroll = scroller() ? scroller().scrollTop : 0;
    app.replaceChildren();

    const header = el('div', 'panel-header');
    header.append(el('div', 'panel-title', state.file || 'No tracked file open'));
    const controls = el('div', 'panel-controls');
    const label = el('label');
    const checkbox = el('input');
    checkbox.type = 'checkbox';
    checkbox.checked = state.showResolved;
    checkbox.addEventListener('change', () => {
      post({ type: 'show-resolved', visible: checkbox.checked });
    });
    label.append(checkbox, document.createTextNode('Show resolved'));
    controls.append(label);
    header.append(controls);
    app.append(header);

    if (!state.file) {
      app.append(el('div', 'panel-empty', 'Open a tracked file to see its comments here.'));
      return;
    }

    const comments = state.comments
      .filter(comment => state.showResolved || !comment.resolved)
      .sort((left, right) =>
        left.range.start.line - right.range.start.line);

    const host = el('div', 'panel-cards');
    host.id = 'cards';
    host.tabIndex = -1;
    if (!comments.length) {
      host.append(el('div', 'panel-empty', 'No comments in this file yet.'));
      app.append(host);
      return;
    }

    const track = el('div', 'panel-track');
    for (const comment of comments) {
      const card = buildCard(comment);
      if (comment.id === activeCommentId) {
        card.classList.add('active');
      }
      track.append(card);
    }
    host.append(track);
    app.append(host);
    watchScroller(host);
    layout();
    if (geometry && !userScrolling()) {
      followEditor(false);
    } else {
      host.scrollTop = previousScroll;
    }
  };

  window.addEventListener('message', event => {
    const message = event.data;
    if (message.type === 'state') {
      state = {
        file: message.file,
        showResolved: message.showResolved,
        comments: message.comments
      };
      geometry = message.geometry || null;
      topRow = message.topRow || 0;
      render();
    } else if (message.type === 'anchor') {
      if (message.geometry !== undefined) {
        geometry = message.geometry || null;
        layout();
      }
      topRow = message.topRow;
      followEditor();
    } else if (message.type === 'highlight') {
      activeCommentId = message.commentId;
      if (message.scroll !== false && geometry) {
        pivotId = activeCommentId;
        layout();
      }
      for (const card of document.querySelectorAll('.collab-comments-card.active')) {
        card.classList.remove('active');
      }
      if (activeCommentId) {
        const card = document.querySelector(`[data-comment-id="${CSS.escape(activeCommentId)}"]`);
        if (card) {
          card.classList.add('active');
          if (message.scroll !== false && !geometry) {
            card.scrollIntoView({ block: 'nearest' });
          }
        }
      }
    }
  });

  // Card heights change with the panel width, and the scroll range with its height.
  new ResizeObserver(() => {
    layout();
    followEditor(false);
  }).observe(document.getElementById('app'));

  render();
})();
