import * as path from 'path';
import * as fs from 'fs';
import { spawn } from 'child_process';
import { randomUUID } from 'crypto';
import * as vscode from 'vscode';
import {
  captureAnchor,
  locateAnchor,
  LocatedAnchor,
  offsetToPosition,
  positionToOffset,
  TextChange,
  transformRange
} from './anchors';
import {
  collapseTrackedChangesBetweenReplies,
  CommentData,
  CommentReplyData,
  CommentStore,
  hasMergeableTrackedChanges,
  StoredPosition,
  StoredRange,
  TrackedTextChangeData
} from './model';
import { CommentRepository, ReloadResult } from './repository';
import { decideApplySuggestion, prepareNewSuggestion } from './suggestions';
import {
  FeedbackCandidate,
  MAX_FEEDBACK_BYTES,
  parseFeedbackFile,
  prepareFeedbackImport,
  reviewCopyId
} from './webFeedback';
import { extractWordSuggestions, prepareWordSuggestions, SuggestionCandidate } from './wordSuggestions';
import { commentInViewport, HighlightCandidate, nearestCommentAtLine } from './highlight';
import {
  buildRowOffsets,
  characterOfRow,
  editorLineHeight,
  observeWrap,
  PanelGeometry,
  resolveWrapWidth,
  rowOfCharacter,
  WrapLearning
} from './panelGeometry';
import { PanelState, WebviewSurface } from './webviewSurface';
import { PanelRequest } from './panelProtocol';
import { QuartoAction, QuartoBridgeState, QuartoPreviewBridge } from './quartoBridge';
import { mapRenderedSelection, sourceHash } from './quartoMapping';
import {
  describeShareReport,
  documentUsesCollabFilter,
  parseShareReport,
  reviewCopyName,
  ShareFormat
} from './shareReport';
import {
  appendSafeThreadTimestamp,
  candidateSummary,
  canonicalWordText,
  extractWordComments,
  MAX_DOCX_BYTES,
  MAX_PANDOC_JSON_BYTES,
  prepareWordImport,
  WordImportCandidate,
  wordImportStoreFingerprint
} from './wordComments';

const SAVE_DELAY_MS = 500;
const EXTERNAL_RELOAD_DELAY_MS = 150;
const TRACKED_CHANGE_COALESCE_MS = 2_000;
const SELECTION_SYNC_DELAY_MS = 250;

let webviewSurface: WebviewSurface;
let commentHighlightDecoration: vscode.TextEditorDecorationType;
let resolvedHighlightDecoration: vscode.TextEditorDecorationType;
let commentsTreeProvider: CommentsTreeProvider;
let repository: CommentRepository | undefined;
let workspaceFolder: vscode.WorkspaceFolder | undefined;
let commentStore: CommentStore = { comments: [] };
let saveTimeout: NodeJS.Timeout | undefined;
let reloadTimeout: NodeJS.Timeout | undefined;
let selectionSyncTimeout: NodeJS.Timeout | undefined;
let restoreVersion = 0;
let showResolvedComments = false;
let quartoBridge: QuartoPreviewBridge | undefined;
let wordImportOutput: vscode.OutputChannel;
let webFeedbackOutput: vscode.OutputChannel;
let shareOutput: vscode.OutputChannel;
let bundledFilterPath: string;

const anchorConfidence = new Map<string, LocatedAnchor['confidence']>();
const pendingTrackedChanges = new Map<string, {
  changeId: string;
  originalText: string;
  timeout: NodeJS.Timeout;
}>();

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  workspaceFolder = vscode.workspace.workspaceFolders?.[0];
  if (workspaceFolder) {
    repository = new CommentRepository(workspaceFolder.uri.fsPath);
    try {
      commentStore = repository.loadInitial();
    } catch (error) {
      showStoreError('Could not load the comments file', error);
    }
  }

  webviewSurface = new WebviewSurface(
    context.extensionUri,
    loadPanelState,
    request => handlePanelRequest(request)
  );
  commentHighlightDecoration = vscode.window.createTextEditorDecorationType({
    backgroundColor: 'rgba(234, 179, 8, 0.18)',
    borderRadius: '3px'
  });
  resolvedHighlightDecoration = vscode.window.createTextEditorDecorationType({
    backgroundColor: 'rgba(128, 128, 128, 0.12)',
    borderRadius: '3px'
  });

  commentsTreeProvider = new CommentsTreeProvider();
  wordImportOutput = vscode.window.createOutputChannel('Collab Comments: Word Import');
  webFeedbackOutput = vscode.window.createOutputChannel('Collab Comments: Web Feedback Import');
  shareOutput = vscode.window.createOutputChannel('Collab Comments: Share for Review');
  bundledFilterPath = path.join(context.extensionPath, '_extensions', 'collab-comments', 'collab-comments.lua');
  await vscode.commands.executeCommand(
    'setContext',
    'commentTracker.showResolvedComments',
    showResolvedComments
  );
  context.subscriptions.push(
    commentHighlightDecoration,
    resolvedHighlightDecoration,
    wordImportOutput,
    webFeedbackOutput,
    shareOutput,
    vscode.window.registerWebviewViewProvider(WebviewSurface.viewId, webviewSurface),
    vscode.window.registerTreeDataProvider('commentTrackerView', commentsTreeProvider),
    vscode.workspace.onDidChangeTextDocument(handleDocumentChange),
    vscode.window.onDidChangeVisibleTextEditors(() => refreshDecorations()),
    vscode.workspace.onDidSaveTextDocument((document) => {
      if (isStorageUri(document.uri)) {
        scheduleExternalReload(0);
      }
    }),
    vscode.window.onDidChangeActiveTextEditor(() => {
      webviewSurface.pushState();
      refreshDecorations();
    }),
    vscode.window.onDidChangeTextEditorSelection((event) => {
      if (selectionSyncTimeout) {
        clearTimeout(selectionSyncTimeout);
      }
      selectionSyncTimeout = setTimeout(() => {
        selectionSyncTimeout = undefined;
        syncPanelHighlight(event.textEditor);
      }, SELECTION_SYNC_DELAY_MS);
    }),
    vscode.window.onDidChangeTextEditorVisibleRanges((event) => {
      syncPanelScroll(event.textEditor, event.visibleRanges);
    }),
    ...registerCommands()
  );

  if (workspaceFolder && repository) {
    const watcher = vscode.workspace.createFileSystemWatcher(
      new vscode.RelativePattern(workspaceFolder, '.comments/collab-comments.json')
    );
    watcher.onDidCreate(() => scheduleExternalReload(), undefined, context.subscriptions);
    watcher.onDidChange(() => scheduleExternalReload(), undefined, context.subscriptions);
    watcher.onDidDelete(() => scheduleExternalReload(), undefined, context.subscriptions);
    context.subscriptions.push(watcher);
    if (vscode.env.remoteName === undefined) {
      quartoBridge = new QuartoPreviewBridge(workspaceFolder.uri.fsPath, {
        state: bridgeState,
        action: bridgeAction,
        heartbeatStatus: error => {
          if (error) {
            void vscode.window.showWarningMessage(`Collab Comments could not refresh the Quarto preview connection file; previews may stop connecting: ${error.message}`);
          } else {
            void vscode.window.showInformationMessage('Collab Comments Quarto preview connection restored.');
          }
        }
      });
      try {
        await quartoBridge.start();
        context.subscriptions.push({ dispose: () => quartoBridge?.dispose() });
      } catch (error) {
        quartoBridge.dispose();
        quartoBridge = undefined;
        const reason = error instanceof Error ? error.message : String(error);
        void vscode.window.showWarningMessage(`Collab Comments Quarto preview bridge is unavailable: ${reason}`);
      }
    }
  }

  await restoreAllThreads();
}

function registerCommands(): vscode.Disposable[] {
  return [
    vscode.commands.registerCommand('comment-tracker.addComment', addComment),
    vscode.commands.registerCommand('comment-tracker.viewComments', viewComments),
    vscode.commands.registerCommand('comment-tracker.deleteComment', deleteComment),
    vscode.commands.registerCommand('comment-tracker.deleteReply', deleteReplyInteractive),
    vscode.commands.registerCommand(
      'comment-tracker.navigateToComment',
      (comment: CommentData) => navigateToComment(comment)
    ),
    vscode.commands.registerCommand('comment-tracker.exportToMarkdown', exportToMarkdown),
    vscode.commands.registerCommand('comment-tracker.importCommentsFromWord', importCommentsFromWord),
    vscode.commands.registerCommand('comment-tracker.importWebFeedback', importWebFeedback),
    vscode.commands.registerCommand('comment-tracker.shareForReview', shareForReview),
    vscode.commands.registerCommand('comment-tracker.deleteAllComments', deleteAllComments),
    vscode.commands.registerCommand('comment-tracker.openReviewPanel', openReviewPanel),
    vscode.commands.registerCommand(
      'comment-tracker.showResolvedComments',
      () => setResolvedCommentsVisible(true)
    ),
    vscode.commands.registerCommand(
      'comment-tracker.hideResolvedComments',
      () => setResolvedCommentsVisible(false)
    ),
    vscode.commands.registerCommand(
      'comment-tracker.resolveTreeComment',
      (item: CommentTreeItem) => setTreeCommentResolved(item, true)
    ),
    vscode.commands.registerCommand(
      'comment-tracker.unresolveTreeComment',
      (item: CommentTreeItem) => setTreeCommentResolved(item, false)
    )
  ];
}

function isStorageUri(uri: vscode.Uri): boolean {
  if (!repository) {
    return false;
  }
  const candidate = path.normalize(uri.fsPath);
  const storagePath = path.normalize(repository.filePath);
  return process.platform === 'win32'
    ? candidate.toLocaleLowerCase() === storagePath.toLocaleLowerCase()
    : candidate === storagePath;
}

function storageDocumentIsDirty(): boolean {
  return vscode.workspace.textDocuments.some(
    (document) => isStorageUri(document.uri) && document.isDirty
  );
}

function isTrackableDocument(uri: vscode.Uri): boolean {
  return uri.scheme === 'file'
    && workspaceFolder !== undefined
    && vscode.workspace.getWorkspaceFolder(uri)?.uri.toString() === workspaceFolder.uri.toString()
    && !isStorageUri(uri);
}

function relativeFilePath(uri: vscode.Uri): string | undefined {
  if (!isTrackableDocument(uri) || !workspaceFolder) {
    return undefined;
  }
  const relative = path.relative(workspaceFolder.uri.fsPath, uri.fsPath);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    return undefined;
  }
  return relative.split(path.sep).join('/');
}

function uriForComment(comment: CommentData): vscode.Uri | undefined {
  if (!workspaceFolder) {
    return undefined;
  }
  const segments = comment.filePath.split(/[\\/]/).filter(Boolean);
  if (segments.length === 0 || segments.some(segment => segment === '..')) {
    return undefined;
  }
  return vscode.Uri.joinPath(workspaceFolder.uri, ...segments);
}

async function ensureStoreCurrent(): Promise<boolean> {
  if (!repository) {
    vscode.window.showErrorMessage('Open a workspace folder before using Collab Comments.');
    return false;
  }
  if (storageDocumentIsDirty()) {
    vscode.window.showWarningMessage(
      'Save or discard the open comments JSON edits before changing comments in the editor.'
    );
    return false;
  }

  const result = repository.reloadIfChanged();
  if (result.kind === 'failed') {
    showStoreError('Could not check the comments JSON for external changes', result.error);
    return false;
  }
  if (result.kind === 'invalid') {
    showStoreError('The comments JSON is invalid and will not be overwritten', result.error);
    return false;
  }
  if (result.kind === 'loaded' || result.kind === 'deleted') {
    await applyExternalStore(result, false);
  }
  return true;
}

function persistComments(showErrors = true): boolean {
  if (!repository || storageDocumentIsDirty()) {
    return false;
  }

  const result = repository.save(commentStore);
  if (result.kind === 'saved') {
    commentsTreeProvider.refresh();
    webviewSurface.pushState();
    refreshDecorations();
    return true;
  }
  if (result.kind === 'conflict') {
    scheduleExternalReload(0);
    if (showErrors) {
      vscode.window.showWarningMessage(
        'The comments JSON changed outside Collab Comments. It was not overwritten; reloading it now.'
      );
    }
    return false;
  }
  if (showErrors) {
    showStoreError('Failed to save comments', result.error);
  }
  return false;
}

function schedulePersist(): void {
  if (saveTimeout) {
    clearTimeout(saveTimeout);
  }
  saveTimeout = setTimeout(() => {
    saveTimeout = undefined;
    persistComments(false);
  }, SAVE_DELAY_MS);
}

function scheduleExternalReload(delay = EXTERNAL_RELOAD_DELAY_MS): void {
  if (reloadTimeout) {
    clearTimeout(reloadTimeout);
  }
  reloadTimeout = setTimeout(() => {
    reloadTimeout = undefined;
    void reloadExternalStore();
  }, delay);
}

async function reloadExternalStore(): Promise<void> {
  if (!repository || storageDocumentIsDirty()) {
    return;
  }
  const result = repository.reloadIfChanged();
  if (result.kind === 'unchanged') {
    return;
  }
  if (result.kind === 'failed') {
    showStoreError('Could not reload the comments JSON', result.error);
    return;
  }
  if (result.kind === 'invalid') {
    showStoreError('The comments JSON is invalid and has not been applied', result.error);
    return;
  }
  await applyExternalStore(result, true);
}

async function applyExternalStore(
  result: Extract<ReloadResult, { kind: 'loaded' | 'deleted' }>,
  notify: boolean
): Promise<void> {
  if (saveTimeout) {
    clearTimeout(saveTimeout);
    saveTimeout = undefined;
  }
  commentStore = result.store;
  await restoreAllThreads();
  commentsTreeProvider.refresh();
  webviewSurface.pushState();
  refreshDecorations();
  if (notify) {
    vscode.window.showInformationMessage(
      result.kind === 'deleted'
        ? 'Comments were cleared because the comments JSON was removed.'
        : 'Comments reloaded from the updated JSON file.'
    );
  }
}

function showStoreError(prefix: string, error: unknown): void {
  const detail = error instanceof Error ? error.message : String(error);
  console.error(prefix, error);
  vscode.window.showErrorMessage(`${prefix}: ${detail}`);
}

function toStoredRange(range: vscode.Range): StoredRange {
  return {
    start: { line: range.start.line, character: range.start.character },
    end: { line: range.end.line, character: range.end.character }
  };
}

function toVsRange(range: StoredRange): vscode.Range {
  return new vscode.Range(
    range.start.line,
    range.start.character,
    range.end.line,
    range.end.character
  );
}

function rangesEqual(left: StoredRange, right: StoredRange): boolean {
  return left.start.line === right.start.line
    && left.start.character === right.start.character
    && left.end.line === right.end.line
    && left.end.character === right.end.character;
}

function buildCommentData(
  document: vscode.TextDocument,
  filePath: string,
  range: vscode.Range,
  text: string,
  author: string
): CommentData {
  const fullText = document.getText();
  const start = document.offsetAt(range.start);
  const end = document.offsetAt(range.end);
  return {
    id: randomUUID(),
    author,
    timestamp: new Date().toISOString(),
    text,
    filePath,
    range: toStoredRange(range),
    ...captureAnchor(fullText, start, end),
    documentHash: sourceHash(fullText),
    replies: [],
    trackedChanges: [],
    resolved: false
  };
}

function commentHasMergeableTrackedChanges(comment: CommentData): boolean {
  return hasMergeableTrackedChanges(
    comment.trackedChanges,
    comment.replies.map(reply => reply.timestamp)
  );
}

/**
 * Keeps the always-on Word-style highlight in sync: open threads get a soft
 * amber wash, resolved ones (when visible) a faint gray one.
 */
function refreshDecorations(): void {
  for (const editor of vscode.window.visibleTextEditors) {
    const filePath = relativeFilePath(editor.document.uri);
    const active: vscode.Range[] = [];
    const resolved: vscode.Range[] = [];
    if (filePath) {
      for (const comment of commentStore.comments) {
        if (comment.filePath !== filePath) {
          continue;
        }
        if (comment.resolved && !showResolvedComments) {
          continue;
        }
        (comment.resolved ? resolved : active).push(toVsRange(comment.range));
      }
    }
    editor.setDecorations(commentHighlightDecoration, active);
    editor.setDecorations(resolvedHighlightDecoration, resolved);
  }
}

function loadPanelState(): PanelState {
  const editor = vscode.window.activeTextEditor;
  const file = editor ? relativeFilePath(editor.document.uri) : null;
  return {
    file: file ?? null,
    showResolved: showResolvedComments,
    comments: file ? commentStore.comments.filter(comment => comment.filePath === file) : [],
    geometry: editor && file ? panelGeometry(editor, file) : null,
    topRow: editor && file ? topRowOf(editor, panelGeometry(editor, file)) : 0
  };
}

let cachedGeometry: PanelGeometry | undefined;
let wrapLearning: WrapLearning = { observations: [], width: null };

interface EditorLayout {
  lineHeight: number;
  wrap: number | null;
  tabSize: number;
}

function editorTabSize(editor: vscode.TextEditor): number {
  return typeof editor.options.tabSize === 'number' ? editor.options.tabSize : 4;
}

function editorLayout(editor: vscode.TextEditor): EditorLayout {
  const config = vscode.workspace.getConfiguration('editor', editor.document);
  return {
    lineHeight: editorLineHeight(
      config.get<number>('fontSize', 0),
      config.get<number>('lineHeight', 0),
      process.platform === 'darwin'
    ),
    wrap: resolveWrapWidth(
      config.get<string>('wordWrap'),
      config.get<number>('wordWrapColumn'),
      wrapLearning.width
    ),
    tabSize: editorTabSize(editor)
  };
}

/** Estimates where each line and comment of the editor sits so the panel can align cards with them. */
function panelGeometry(editor: vscode.TextEditor, filePath: string): PanelGeometry {
  const document = editor.document;
  const { lineHeight, wrap, tabSize } = editorLayout(editor);
  const comments = commentStore.comments.filter(comment => comment.filePath === filePath);
  const key = [
    document.uri.toString(), document.version, lineHeight, wrap, tabSize,
    ...comments.map(comment => `${comment.id}@${comment.range.start.line}:${comment.range.start.character}`)
  ].join('|');
  if (cachedGeometry?.key !== key) {
    const lines: string[] = [];
    for (let line = 0; line < document.lineCount; line++) {
      lines.push(document.lineAt(line).text);
    }
    const rowOffsets = buildRowOffsets(lines, wrap, tabSize);
    const anchors: Record<string, number> = {};
    for (const comment of comments) {
      const line = Math.min(comment.range.start.line, lines.length - 1);
      anchors[comment.id] = rowOffsets[line]
        + rowOfCharacter(lines[line], comment.range.start.character, wrap, tabSize);
    }
    cachedGeometry = { key, lineHeight, rowOffsets, anchors };
  }
  return cachedGeometry;
}

/** The visual row at the top of the editor: its first completely visible row. */
function topRowOf(editor: vscode.TextEditor, geometry: PanelGeometry): number {
  const start = editor.visibleRanges[0]?.start;
  if (!start || start.line >= editor.document.lineCount) {
    return 0;
  }
  const { wrap, tabSize } = editorLayout(editor);
  return geometry.rowOffsets[start.line]
    + rowOfCharacter(editor.document.lineAt(start.line).text, start.character, wrap, tabSize);
}

function scrollSyncEnabled(): boolean {
  return vscode.workspace.getConfiguration('commentTracker').get<boolean>('scrollSyncPanel', true);
}

function syncPanelHighlight(editor: vscode.TextEditor): void {
  const filePath = relativeFilePath(editor.document.uri);
  if (!filePath) {
    return;
  }
  const line = editor.selection.active.line;
  const candidates = visibleCandidates(filePath);
  webviewSurface.highlight(nearestCommentAtLine(candidates, line));
}

function syncPanelScroll(
  editor: vscode.TextEditor,
  visibleRanges: readonly vscode.Range[]
): void {
  if (!scrollSyncEnabled()) {
    return;
  }
  if (editor !== vscode.window.activeTextEditor) {
    return;
  }
  const filePath = relativeFilePath(editor.document.uri);
  if (!filePath || visibleRanges.length === 0) {
    return;
  }
  const start = visibleRanges[0].start;
  const top = start.line;
  const bottom = visibleRanges[visibleRanges.length - 1].end.line;
  // A top position part-way through a line is where the editor wrapped it,
  // which reveals the wrap width VS Code does not otherwise expose.
  wrapLearning = observeWrap(
    wrapLearning,
    { text: editor.document.lineAt(top).text, character: start.character },
    editorTabSize(editor)
  );
  const geometry = panelGeometry(editor, filePath);
  webviewSurface.anchor(topRowOf(editor, geometry), geometry);
  webviewSurface.highlight(commentInViewport(visibleCandidates(filePath), top, bottom), false);
}

function visibleCandidates(filePath: string): HighlightCandidate[] {
  return commentStore.comments
    .filter(comment => comment.filePath === filePath && (showResolvedComments || !comment.resolved))
    .map(comment => ({
      id: comment.id,
      startLine: comment.range.start.line,
      endLine: comment.range.end.line
    }));
}

async function handlePanelRequest(request: PanelRequest): Promise<void> {
  switch (request.type) {
    case 'reveal-line': {
      const editor = vscode.window.activeTextEditor;
      if (!editor || !scrollSyncEnabled() || !relativeFilePath(editor.document.uri)) {
        return;
      }
      const line = Math.min(request.line, editor.document.lineCount - 1);
      const { wrap, tabSize } = editorLayout(editor);
      const character = characterOfRow(editor.document.lineAt(line).text, request.row, wrap, tabSize);
      const position = new vscode.Position(line, character);
      editor.revealRange(new vscode.Range(position, position), vscode.TextEditorRevealType.AtTop);
      return;
    }
    case 'navigate': {
      const comment = commentStore.comments.find(item => item.id === request.commentId);
      if (comment) {
        await navigateToComment(comment);
      }
      return;
    }
    case 'reply': {
      await applyStoreAction({
        type: 'reply',
        threadId: request.commentId,
        author: getPassiveAuthorName(),
        text: request.text
      });
      return;
    }
    case 'resolve': {
      await applyStoreAction({
        type: 'set-resolved',
        threadId: request.commentId,
        resolved: request.resolved
      });
      return;
    }
    case 'delete-thread': {
      const confirmed = await vscode.window.showWarningMessage(
        'Delete this comment thread?',
        { modal: true },
        'Delete'
      );
      if (confirmed !== 'Delete') {
        return;
      }
      await applyStoreAction({ type: 'delete-thread', threadId: request.commentId });
      return;
    }
    case 'delete-reply': {
      const confirmed = await vscode.window.showWarningMessage(
        'Delete this reply?',
        { modal: true },
        'Delete'
      );
      if (confirmed !== 'Delete') {
        return;
      }
      await applyStoreAction({
        type: 'delete-reply',
        threadId: request.commentId,
        replyId: request.replyId
      });
      return;
    }
    case 'merge-tracked-changes': {
      const comment = commentStore.comments.find(item => item.id === request.commentId);
      if (!comment || !commentHasMergeableTrackedChanges(comment)) {
        vscode.window.showInformationMessage(
          'This thread has no consecutive tracked changes to merge.'
        );
        return;
      }
      const merged = collapseTrackedChangesBetweenReplies(
        comment.trackedChanges,
        comment.replies.map(reply => reply.timestamp)
      );
      const removedCount = comment.trackedChanges.length - merged.length;
      const confirmed = await vscode.window.showWarningMessage(
        `Remove ${removedCount} intermediate tracked `
          + `change${removedCount === 1 ? '' : 's'}? Changes separated by replies will remain separate.`,
        { modal: true },
        'Merge'
      );
      if (confirmed !== 'Merge') {
        return;
      }
      await applyStoreAction({ type: 'merge-tracked-changes', threadId: request.commentId });
      return;
    }
    case 'apply-suggestion': {
      await applySuggestion(request.commentId);
      return;
    }
    case 'show-resolved': {
      await setResolvedCommentsVisible(request.visible);
      return;
    }
  }
}

/**
 * Makes a suggestion thread's edit in the editor, as an undoable change, and
 * resolves the thread. Importing never edits source: this explicit action is
 * the only way a suggestion reaches the file.
 */
async function applySuggestion(commentId: string): Promise<void> {
  const comment = commentStore.comments.find(item => item.id === commentId);
  const uri = comment ? uriForComment(comment) : undefined;
  if (!comment || !uri) {
    vscode.window.showErrorMessage('That suggestion no longer exists.');
    return;
  }
  const document = await vscode.workspace.openTextDocument(uri);
  const range = locateComment(document, comment);
  if (anchorConfidence.get(comment.id) === 'position') {
    vscode.window.showWarningMessage('The suggested edit was not applied: its text can no longer be found in the file.');
    return;
  }
  const decision = decideApplySuggestion(comment, document.getText(range));
  if (!decision.ok) {
    vscode.window.showWarningMessage(`The suggested edit was not applied. ${decision.reason}`);
    return;
  }
  // Edit only the text the decision was made on.
  const version = document.version;
  const editor = await vscode.window.showTextDocument(document);
  const applied = await editor.edit(builder => {
    if (document.version === version) {
      builder.replace(range, decision.newText);
    }
  });
  if (!applied || document.version === version) {
    vscode.window.showWarningMessage('The suggested edit was not applied because the file changed. Try again.');
    return;
  }
  const end = document.positionAt(document.offsetAt(range.start) + decision.newText.length);
  editor.selection = new vscode.Selection(range.start, end);
  editor.revealRange(new vscode.Range(range.start, end), vscode.TextEditorRevealType.InCenterIfOutsideViewport);
  try {
    await applyStoreAction({ type: 'set-resolved', threadId: comment.id, resolved: true });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    vscode.window.showWarningMessage(`The edit was made, but the thread could not be resolved: ${detail}`);
  }
}

type StoreAction =
  | { type: 'reply'; threadId: string; author: string; text: string }
  | { type: 'set-resolved'; threadId: string; resolved: boolean }
  | { type: 'delete-thread'; threadId: string }
  | { type: 'delete-reply'; threadId: string; replyId: string }
  | { type: 'merge-tracked-changes'; threadId: string };

/**
 * The one mutation path for thread-level store changes. The Quarto preview
 * bridge and the review panel both route through here so guards (dirty
 * storage, external edits) and rollback behave identically everywhere.
 */
async function applyStoreAction(action: StoreAction, filePath?: string): Promise<boolean> {
  if (!await ensureStoreCurrent()) {
    return false;
  }
  const snapshot = structuredClone(commentStore);
  const find = (id: string): CommentData => {
    const comment = commentStore.comments.find(item =>
      item.id === id && (filePath === undefined || item.filePath === filePath)
    );
    if (!comment) {
      throw new Error('The requested comment thread no longer exists.');
    }
    return comment;
  };
  try {
    if (action.type === 'reply') {
      const comment = find(action.threadId);
      // A reply is a conversation boundary: later text edits must start a new
      // tracked-change run even if they occur within the typing debounce window.
      clearPendingTrackedChange(comment.id);
      const timestamp = appendSafeThreadTimestamp(comment, new Date().toISOString());
      if (!timestamp) {
        throw new Error('A reply cannot be ordered safely after the existing thread timestamps.');
      }
      comment.replies.push({
        id: randomUUID(),
        author: action.author,
        timestamp,
        text: action.text
      });
    } else if (action.type === 'set-resolved') {
      const comment = find(action.threadId);
      comment.resolved = action.resolved;
    } else if (action.type === 'delete-thread') {
      const comment = find(action.threadId);
      commentStore.comments = commentStore.comments.filter(item => item.id !== comment.id);
      anchorConfidence.delete(comment.id);
      clearPendingTrackedChange(comment.id);
    } else if (action.type === 'delete-reply') {
      const comment = find(action.threadId);
      if (!comment.replies.some(reply => reply.id === action.replyId)) {
        throw new Error('The requested reply no longer exists.');
      }
      comment.replies = comment.replies.filter(reply => reply.id !== action.replyId);
    } else if (action.type === 'merge-tracked-changes') {
      const comment = find(action.threadId);
      if (!commentHasMergeableTrackedChanges(comment)) {
        throw new Error('There are no consecutive tracked changes to merge.');
      }
      clearPendingTrackedChange(comment.id);
      comment.trackedChanges = collapseTrackedChangesBetweenReplies(
        comment.trackedChanges,
        comment.replies.map(reply => reply.timestamp)
      );
    }
    if (!persistComments()) {
      // A request is not allowed to leave the UI showing a mutation that was
      // rejected because another process changed the JSON store.
      throw new Error('The comments store could not be saved without overwriting external changes.');
    }
    return true;
  } catch (error) {
    commentStore = snapshot;
    await restoreAllThreads();
    throw error;
  }
}

interface BridgeSource {
  relative: string;
  text: string;
  hash: string;
}

function bridgeSource(filePath: string): BridgeSource {
  const uri = vscode.Uri.file(filePath);
  const relative = relativeFilePath(uri);
  if (!relative || path.extname(relative).toLowerCase() !== '.qmd') {
    throw new Error('Only QMD files in the current workspace can use preview comments.');
  }
  const open = vscode.workspace.textDocuments.find(document => document.uri.fsPath === uri.fsPath);
  if (open?.isDirty) {
    throw new Error('Save the QMD document before changing its preview comments.');
  }
  const text = fs.readFileSync(uri.fsPath, 'utf8');
  return { relative, text, hash: sourceHash(text) };
}

function buildBridgeState(source: BridgeSource): QuartoBridgeState {
  return {
    sourceText: source.text,
    sourceHash: source.hash,
    author: getPassiveAuthorName(),
    comments: commentStore.comments.filter(comment => comment.filePath === source.relative),
    etag: sourceHash(`${source.hash}:${JSON.stringify(commentStore)}`)
  };
}

async function bridgeState(filePath: string): Promise<QuartoBridgeState> {
  if (!await ensureStoreCurrent()) {
    throw new Error('The comments store is dirty, invalid, or changed externally.');
  }
  const source = bridgeSource(filePath);
  return buildBridgeState(source);
}

async function bridgeAction(
  filePath: string,
  action: QuartoAction
): Promise<QuartoBridgeState | { status: string }> {
  const source = bridgeSource(filePath);
  if (action.type === 'navigate') {
    if (!await ensureStoreCurrent()) {
      throw new Error('The comments store is dirty, invalid, or changed externally.');
    }
    await navigateToComment(findBridgeComment(source.relative, action.threadId));
    return { status: 'navigated' };
  }
  if (action.type === 'add' || action.type === 'suggest') {
    if (!await ensureStoreCurrent()) {
      throw new Error('The comments store is dirty, invalid, or changed externally.');
    }
    const snapshot = structuredClone(commentStore);
    try {
      if (action.sourceHash !== source.hash) {
        throw new Error(`The preview is stale. Refresh it before adding a ${action.type === 'add' ? 'comment' : 'suggestion'}.`);
      }
      const mapped = mapRenderedSelection(source.text, action.selection);
      if (!mapped) {
        throw new Error('That rendered selection cannot be mapped uniquely to QMD source text.');
      }
      let text = action.text;
      let suggestion: CommentData['suggestion'];
      if (action.type === 'suggest') {
        const decision = prepareNewSuggestion(action.selection.text, mapped.selectedText, action.newText, action.text);
        if (!decision.ok) {
          throw new Error(decision.reason);
        }
        text = decision.text;
        suggestion = { previousText: decision.previousText, newText: decision.newText };
      }
      const comment: CommentData = {
        id: randomUUID(), author: action.author, timestamp: new Date().toISOString(), text,
        filePath: source.relative, range: mapped.range, selectedText: mapped.selectedText,
        contextBefore: mapped.contextBefore, contextAfter: mapped.contextAfter,
        documentHash: source.hash, replies: [], trackedChanges: [], resolved: false,
        ...(suggestion ? { suggestion } : {})
      };
      commentStore.comments.push(comment);
      anchorConfidence.set(comment.id, 'exact');
      if (!persistComments()) {
        // A bridge request is not allowed to leave VS Code showing a mutation
        // that was rejected because another process changed the JSON store.
        throw new Error('The comments store could not be saved without overwriting external changes.');
      }
    } catch (error) {
      commentStore = snapshot;
      await restoreAllThreads();
      throw error;
    }
    return buildBridgeState(source);
  }
  if (!await applyStoreAction(action, source.relative)) {
    throw new Error('The comments store is dirty, invalid, or changed externally.');
  }
  return buildBridgeState(source);
}

function findBridgeComment(relative: string, threadId: string): CommentData {
  const comment = commentStore.comments.find(item => item.id === threadId && item.filePath === relative);
  if (!comment) {
    throw new Error('The requested comment thread no longer exists.');
  }
  return comment;
}

function locateComment(document: vscode.TextDocument, comment: CommentData): vscode.Range {
  const text = document.getText();
  const currentHash = sourceHash(text);
  const located = comment.documentHash === currentHash
    ? {
      start: positionToOffset(text, comment.range.start),
      end: positionToOffset(text, comment.range.end),
      confidence: 'exact' as const
    }
    : locateAnchor(text, comment);
  comment.range = {
    start: offsetToPosition(text, located.start),
    end: offsetToPosition(text, located.end)
  };
  comment.documentHash = currentHash;
  anchorConfidence.set(comment.id, located.confidence);
  return toVsRange(comment.range);
}

async function restoreAllThreads(): Promise<void> {
  const version = ++restoreVersion;
  clearAllPendingTrackedChanges();
  anchorConfidence.clear();

  for (const comment of commentStore.comments) {
    if (version !== restoreVersion) {
      return;
    }
    const uri = uriForComment(comment);
    if (!uri) {
      continue;
    }
    try {
      const document = await vscode.workspace.openTextDocument(uri);
      if (version !== restoreVersion) {
        return;
      }
      locateComment(document, comment);
    } catch (error) {
      anchorConfidence.set(comment.id, 'position');
      console.warn(`Could not restore comment ${comment.id} for ${comment.filePath}`, error);
    }
  }
  webviewSurface.pushState();
  refreshDecorations();
}

async function getAuthorName(): Promise<string | undefined> {
  const configured = vscode.workspace
    .getConfiguration('commentTracker')
    .get<string>('defaultAuthor')
    ?.trim();
  if (configured) {
    return configured;
  }
  return vscode.window.showInputBox({
    prompt: 'Enter your name (or set a default in settings)',
    placeHolder: 'Your name',
    value: process.env.USER || process.env.USERNAME || 'Anonymous'
  });
}

function getPassiveAuthorName(): string {
  return vscode.workspace
    .getConfiguration('commentTracker')
    .get<string>('defaultAuthor')
    ?.trim()
    || process.env.USER
    || process.env.USERNAME
    || 'Unknown editor';
}

async function addComment(): Promise<void> {
  const editor = vscode.window.activeTextEditor;
  const filePath = editor && relativeFilePath(editor.document.uri);
  if (!editor || !filePath) {
    vscode.window.showErrorMessage('Open a file in the current workspace before adding a comment.');
    return;
  }
  if (!await ensureStoreCurrent()) {
    return;
  }

  const selection = editor.selection;
  const range = selection.isEmpty
    ? editor.document.lineAt(selection.start.line).range
    : new vscode.Range(selection.start, selection.end);
  const text = await vscode.window.showInputBox({
    prompt: 'Enter your comment',
    placeHolder: 'Type your comment here...'
  });
  if (!text?.trim()) {
    return;
  }
  const author = await getAuthorName();
  if (!author?.trim()) {
    return;
  }

  // The prompts can take a while: the store may have been edited or reloaded
  // meanwhile, so check again rather than saving over (or losing to) it.
  if (!await ensureStoreCurrent()) {
    await offerUnsavedCommentText(text.trim());
    return;
  }
  const comment = buildCommentData(editor.document, filePath, range, text.trim(), author.trim());
  commentStore.comments.push(comment);
  anchorConfidence.set(comment.id, 'exact');
  if (!persistComments()) {
    commentStore.comments = commentStore.comments.filter(item => item.id !== comment.id);
    anchorConfidence.delete(comment.id);
    commentsTreeProvider.refresh();
    webviewSurface.pushState();
    refreshDecorations();
    await offerUnsavedCommentText(text.trim());
  }
}

async function offerUnsavedCommentText(text: string): Promise<void> {
  const choice = await vscode.window.showWarningMessage(
    'Your comment was not added because the comments store could not be saved safely.',
    'Copy Comment Text'
  );
  if (choice === 'Copy Comment Text') {
    await vscode.env.clipboard.writeText(text);
  }
}

async function setTreeCommentResolved(
  item: CommentTreeItem | undefined,
  requestedState: boolean
): Promise<void> {
  if (!item || item.kind !== 'comment') {
    return;
  }
  await applyStoreAction({
    type: 'set-resolved',
    threadId: item.comment.id,
    resolved: requestedState
  });
}

async function deleteComment(): Promise<void> {
  const editor = vscode.window.activeTextEditor;
  const filePath = editor ? relativeFilePath(editor.document.uri) : undefined;
  if (!filePath) {
    vscode.window.showInformationMessage('No tracked file is currently open.');
    return;
  }
  // ensureStoreCurrent explains why the store cannot be changed.
  if (!await ensureStoreCurrent()) {
    return;
  }
  const comments = commentStore.comments.filter(comment => comment.filePath === filePath);
  if (comments.length === 0) {
    vscode.window.showInformationMessage('No comments found for this file.');
    return;
  }
  const selected = await vscode.window.showQuickPick(
    comments.map(comment => ({
      label: `Line ${comment.range.start.line + 1}: ${comment.text}`,
      description: `by ${comment.author}`,
      comment
    })),
    { placeHolder: 'Select a comment to delete' }
  );
  if (!selected) {
    return;
  }
  const confirmed = await vscode.window.showWarningMessage(
    `Delete "${selected.comment.text}"?`,
    { modal: true },
    'Delete'
  );
  if (confirmed === 'Delete') {
    await applyStoreAction({ type: 'delete-thread', threadId: selected.comment.id });
  }
}

async function deleteReplyInteractive(): Promise<void> {
  const editor = vscode.window.activeTextEditor;
  const filePath = editor ? relativeFilePath(editor.document.uri) : undefined;
  if (!filePath || !await ensureStoreCurrent()) {
    return;
  }
  const replies = commentStore.comments
    .filter(comment => comment.filePath === filePath)
    .flatMap(comment => comment.replies.map(reply => ({ comment, reply })));
  if (replies.length === 0) {
    vscode.window.showInformationMessage('No replies found in this file.');
    return;
  }
  const selected = await vscode.window.showQuickPick(
    replies.map(item => ({
      label: item.reply.text,
      description: `Reply by ${item.reply.author}, line ${item.comment.range.start.line + 1}`,
      ...item
    })),
    { placeHolder: 'Select a reply to delete' }
  );
  if (!selected) {
    return;
  }
  const confirmed = await vscode.window.showWarningMessage(
    `Delete reply "${selected.reply.text}"?`,
    { modal: true },
    'Delete'
  );
  if (confirmed !== 'Delete') {
    return;
  }
  await applyStoreAction({
    type: 'delete-reply',
    threadId: selected.comment.id,
    replyId: selected.reply.id
  });
}

async function deleteAllComments(): Promise<void> {
  // ensureStoreCurrent explains why the store cannot be changed.
  if (!await ensureStoreCurrent()) {
    return;
  }
  if (commentStore.comments.length === 0) {
    vscode.window.showInformationMessage('There are no comments to delete.');
    return;
  }
  const confirmed = await vscode.window.showWarningMessage(
    'Delete all comments for this workspace?',
    { modal: true },
    'Delete'
  );
  if (confirmed !== 'Delete') {
    return;
  }
  commentStore = { comments: [] };
  anchorConfidence.clear();
  clearAllPendingTrackedChanges();
  persistComments();
}

function compareStoredPositions(left: StoredPosition, right: StoredPosition): number {
  return left.line - right.line || left.character - right.character;
}

function changeTouchesRange(change: TextChange, range: StoredRange): boolean {
  const changeIsInsertion = compareStoredPositions(change.range.start, change.range.end) === 0;
  if (changeIsInsertion) {
    return compareStoredPositions(change.range.start, range.start) >= 0
      && compareStoredPositions(change.range.start, range.end) <= 0;
  }
  return compareStoredPositions(change.range.start, range.end) < 0
    && compareStoredPositions(change.range.end, range.start) > 0;
}

function clearPendingTrackedChange(commentId: string): void {
  const pending = pendingTrackedChanges.get(commentId);
  if (pending) {
    clearTimeout(pending.timeout);
    pendingTrackedChanges.delete(commentId);
  }
}

function clearAllPendingTrackedChanges(): void {
  for (const pending of pendingTrackedChanges.values()) {
    clearTimeout(pending.timeout);
  }
  pendingTrackedChanges.clear();
}

function recordTrackedTextChange(
  comment: CommentData,
  previousText: string,
  newText: string
): void {
  if (previousText === newText) {
    return;
  }

  const pending = pendingTrackedChanges.get(comment.id);
  if (pending) {
    const existing = comment.trackedChanges.find(change => change.id === pending.changeId);
    if (existing) {
      clearTimeout(pending.timeout);
      if (newText === pending.originalText) {
        comment.trackedChanges = comment.trackedChanges.filter(
          change => change.id !== pending.changeId
        );
        pendingTrackedChanges.delete(comment.id);
      } else {
        existing.newText = newText;
        pending.timeout = setTimeout(
          () => pendingTrackedChanges.delete(comment.id),
          TRACKED_CHANGE_COALESCE_MS
        );
      }
      return;
    }
    clearPendingTrackedChange(comment.id);
  }

  const timestamp = appendSafeThreadTimestamp(comment, new Date().toISOString());
  if (!timestamp) {
    vscode.window.showWarningMessage('A tracked change could not be recorded safely because the thread contains an unsupported timestamp.');
    return;
  }
  const change: TrackedTextChangeData = {
    id: randomUUID(),
    author: getPassiveAuthorName(),
    timestamp,
    previousText,
    newText
  };
  comment.trackedChanges.push(change);
  pendingTrackedChanges.set(comment.id, {
    changeId: change.id,
    originalText: previousText,
    timeout: setTimeout(
      () => pendingTrackedChanges.delete(comment.id),
      TRACKED_CHANGE_COALESCE_MS
    )
  });
}

function handleDocumentChange(event: vscode.TextDocumentChangeEvent): void {
  if (isStorageUri(event.document.uri) || event.contentChanges.length === 0) {
    return;
  }
  const filePath = relativeFilePath(event.document.uri);
  if (!filePath) {
    return;
  }
  const comments = commentStore.comments.filter(comment => comment.filePath === filePath);
  if (comments.length === 0) {
    return;
  }

  const changes: TextChange[] = event.contentChanges.map(change => ({
    range: toStoredRange(change.range),
    text: change.text
  }));
  const text = event.document.getText();
  const currentHash = sourceHash(text);
  let changed = false;

  for (const comment of comments) {
    const previousRange = comment.range;
    const previousHash = comment.documentHash;
    const previousSelectedText = comment.selectedText;
    const selectionWasEdited = changes.some(change => changeTouchesRange(change, previousRange));
    const provisionalRange = transformRange(previousRange, changes);
    const located = locateAnchor(text, {
      ...comment,
      range: provisionalRange,
      preferRange: selectionWasEdited,
      trustRange: true
    });
    const newRange: StoredRange = {
      start: offsetToPosition(text, located.start),
      end: offsetToPosition(text, located.end)
    };
    comment.range = newRange;
    comment.documentHash = currentHash;
    anchorConfidence.set(comment.id, located.confidence);

    if (located.confidence === 'context'
      || (located.confidence === 'position' && selectionWasEdited)) {
      const refreshed = captureAnchor(text, located.start, located.end);
      if (previousSelectedText !== undefined) {
        recordTrackedTextChange(
          comment,
          previousSelectedText,
          refreshed.selectedText ?? ''
        );
      }
      Object.assign(comment, refreshed);
    } else if (located.confidence === 'exact') {
      const refreshed = captureAnchor(text, located.start, located.end);
      comment.contextBefore = refreshed.contextBefore;
      comment.contextAfter = refreshed.contextAfter;
    }
    changed = changed
      || !rangesEqual(previousRange, newRange)
      || previousHash !== currentHash;
  }

  if (changed) {
    commentsTreeProvider.refresh();
    schedulePersist();
    refreshDecorations();
  }
}

async function navigateToComment(comment: CommentData): Promise<void> {
  const uri = uriForComment(comment);
  if (!uri) {
    return;
  }
  try {
    const document = await vscode.workspace.openTextDocument(uri);
    const range = locateComment(document, comment);
    const editor = await vscode.window.showTextDocument(document);
    editor.selection = new vscode.Selection(range.start, range.end);
    editor.revealRange(range, vscode.TextEditorRevealType.InCenter);
  } catch (error) {
    vscode.window.showErrorMessage(`Could not open ${comment.filePath}: ${String(error)}`);
  }
}

async function viewComments(): Promise<void> {
  const editor = vscode.window.activeTextEditor;
  const filePath = editor ? relativeFilePath(editor.document.uri) : undefined;
  if (!filePath) {
    vscode.window.showInformationMessage('No tracked file is currently open.');
    return;
  }
  const comments = commentStore.comments.filter(comment => comment.filePath === filePath);
  if (comments.length === 0) {
    vscode.window.showInformationMessage('No comments found for this file.');
    return;
  }
  const selected = await vscode.window.showQuickPick(
    comments.map(comment => ({
      label: `Line ${comment.range.start.line + 1}: ${comment.text}`,
      description: `${comment.resolved ? 'Resolved' : 'Open'} · ${comment.author}`,
      comment
    })),
    { placeHolder: 'Select a comment to view' }
  );
  if (selected) {
    await navigateToComment(selected.comment);
  }
}

async function openReviewPanel(): Promise<void> {
  try {
    await vscode.commands.executeCommand(`${WebviewSurface.viewId}.focus`);
  } catch {
    await vscode.commands.executeCommand('workbench.view.extension.comment-tracker-container');
  }
}

async function setResolvedCommentsVisible(visible: boolean): Promise<void> {
  showResolvedComments = visible;
  await vscode.commands.executeCommand(
    'setContext',
    'commentTracker.showResolvedComments',
    visible
  );
  commentsTreeProvider.refresh();
  webviewSurface.pushState();
  refreshDecorations();
}

async function exportToMarkdown(): Promise<void> {
  if (commentStore.comments.length === 0) {
    vscode.window.showInformationMessage('No comments to export.');
    return;
  }

  const grouped = new Map<string, CommentData[]>();
  for (const comment of commentStore.comments) {
    const comments = grouped.get(comment.filePath);
    if (comments) {
      comments.push(comment);
    } else {
      grouped.set(comment.filePath, [comment]);
    }
  }

  let markdown = '# Comments\n\n';
  for (const [filePath, comments] of grouped) {
    markdown += `## ${filePath}\n\n`;
    for (const comment of comments) {
      markdown += `- [${comment.resolved ? 'x' : ' '}] Line ${comment.range.start.line + 1}`;
      const uri = uriForComment(comment);
      if (uri) {
        try {
          const document = await vscode.workspace.openTextDocument(uri);
          const quote = document.getText(locateComment(document, comment)).trim();
          if (quote) {
            markdown += `\n${quote.split(/\r?\n/).map(line => `> ${line}`).join('\n')}\n`;
          }
        } catch {
          // Keep the export useful even if a referenced file was removed.
        }
      }
      markdown += `\n${comment.author}: ${comment.text}\n`;
      const activity = [
        ...comment.replies.map(reply => ({
          timestamp: reply.timestamp,
          markdown: `  - ${reply.author}: ${reply.text}\n`
        })),
        ...comment.trackedChanges.map(change => ({
          timestamp: change.timestamp,
          markdown: `  - ${change.author} changed selected text from `
            + `\`${JSON.stringify(change.previousText).replace(/`/g, '\\`')}\` to `
            + `\`${JSON.stringify(change.newText).replace(/`/g, '\\`')}\`\n`
        }))
      ].sort((left, right) => left.timestamp.localeCompare(right.timestamp));
      for (const item of activity) {
        markdown += item.markdown;
      }
      markdown += '\n';
    }
  }

  await vscode.env.clipboard.writeText(markdown);
  const document = await vscode.workspace.openTextDocument({
    content: markdown,
    language: 'markdown'
  });
  await vscode.window.showTextDocument(document);
  vscode.window.showInformationMessage('Comments exported and copied to the clipboard.');
}

const MAX_PANDOC_STDERR_BYTES = 16 * 1024;
const MAX_WORD_IMPORT_QMD_BYTES = 20 * 1024 * 1024;

interface QuartoResult {
  stdout: string;
  stderr: string;
}

interface QuartoRunOptions {
  /** What is being done, for error messages: "Quarto Pandoc", "Quarto render". */
  label: string;
  maxStdoutBytes: number;
  maxStderrBytes: number;
  cancelledMessage: string;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
}

function runQuarto(
  args: string[],
  options: QuartoRunOptions,
  cancellation: vscode.CancellationToken
): Promise<QuartoResult> {
  return new Promise((resolve, reject) => {
    const process = spawn('quarto', args, {
      cwd: options.cwd,
      env: options.env,
      shell: false,
      windowsHide: true
    });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let stdoutBytes = 0;
    let stderrBytes = 0;
    let finished = false;
    const finish = (error?: Error, result?: QuartoResult): void => {
      if (finished) {return;}
      finished = true;
      cancellationSubscription.dispose();
      if (error) {reject(error);}
      else if (result) {resolve(result);}
    };
    const cancellationSubscription = cancellation.onCancellationRequested(() => {
      process.kill();
      finish(new Error(options.cancelledMessage));
    });
    process.stdout.on('data', (chunk: Buffer) => {
      stdoutBytes += chunk.length;
      if (stdoutBytes > options.maxStdoutBytes) {
        process.kill();
        finish(new Error(`${options.label} output exceeds the ${options.maxStdoutBytes} byte safety limit.`));
      } else {
        stdout.push(chunk);
      }
    });
    process.stderr.on('data', (chunk: Buffer) => {
      if (stderrBytes < options.maxStderrBytes) {
        const remaining = options.maxStderrBytes - stderrBytes;
        stderr.push(chunk.subarray(0, remaining));
        stderrBytes += Math.min(chunk.length, remaining);
      }
    });
    process.on('error', error => finish(new Error(`Could not start Quarto: ${error.message}`)));
    process.on('close', code => {
      const result = { stdout: Buffer.concat(stdout).toString('utf8'), stderr: Buffer.concat(stderr).toString('utf8') };
      if (code !== 0) {
        finish(new Error(`${options.label} failed (exit ${code ?? 'unknown'}): ${result.stderr.trim() || 'no diagnostic output'}`));
      } else {
        finish(undefined, result);
      }
    });
  });
}

function runQuartoPandoc(docxPath: string, cancellation: vscode.CancellationToken): Promise<QuartoResult> {
  return runQuarto(['pandoc', docxPath, '--track-changes=all', '--to=json'], {
    label: 'Quarto Pandoc',
    maxStdoutBytes: MAX_PANDOC_JSON_BYTES,
    maxStderrBytes: MAX_PANDOC_STDERR_BYTES,
    cancelledMessage: 'Word import was cancelled.'
  }, cancellation);
}

interface WordImportTarget {
  uri: vscode.Uri;
  filePath: string;
  source: string;
}

function readWordImportTarget(uri: vscode.Uri): WordImportTarget | undefined {
  const filePath = relativeFilePath(uri);
  if (!filePath || path.extname(filePath).toLowerCase() !== '.qmd') {
    vscode.window.showErrorMessage('The import target must be a QMD file in the first workspace folder.');
    return undefined;
  }
  const open = vscode.workspace.textDocuments.find(document => document.uri.toString() === uri.toString());
  if (open?.isDirty) {
    vscode.window.showWarningMessage('Save the QMD file before importing comments.');
    return undefined;
  }
  try {
    const stat = fs.statSync(uri.fsPath);
    if (!stat.isFile() || stat.size > MAX_WORD_IMPORT_QMD_BYTES) {
      vscode.window.showErrorMessage(`The import target QMD must be no larger than ${MAX_WORD_IMPORT_QMD_BYTES} bytes.`);
      return undefined;
    }
    const source = fs.readFileSync(uri.fsPath);
    if (source.length > MAX_WORD_IMPORT_QMD_BYTES) {
      vscode.window.showErrorMessage(`The import target QMD must be no larger than ${MAX_WORD_IMPORT_QMD_BYTES} bytes.`);
      return undefined;
    }
    return { uri, filePath, source: source.toString('utf8') };
  } catch (error) {
    vscode.window.showErrorMessage(`Could not read the import target QMD file: ${String(error)}`);
    return undefined;
  }
}

function wordImportTarget(): WordImportTarget | undefined {
  const editor = vscode.window.activeTextEditor;
  if (!editor) {
    vscode.window.showErrorMessage('Open a saved QMD file in the first workspace folder before importing comments.');
    return undefined;
  }
  return readWordImportTarget(editor.document.uri);
}

function describeWordCandidate(candidate: WordImportCandidate): string {
  if (candidate.kind === 'new') {return `New · line ${candidate.comment.range.start.line + 1} · ${candidate.wordComment.author}`;}
  if (candidate.kind === 'changed') {return `Changed · ${candidate.replyAuthor}`;}
  if (candidate.kind === 'reply') {return `Reply · ${candidate.wordComment.author}`;}
  return candidate.kind;
}

// Quarto prints its resolved options for every render, so allow far more
// diagnostic output than a Pandoc read, but still bound it.
const MAX_SHARE_OUTPUT_BYTES = 4 * 1024 * 1024;
// Read by the collab-comments Lua filter.
const SHARE_ENVIRONMENT_VARIABLE = 'COLLAB_COMMENTS_SHARE';
const REVIEWER_NOTE_ENVIRONMENT_VARIABLE = 'COLLAB_COMMENTS_REVIEWER_NOTE';

interface ShareChoice extends vscode.QuickPickItem {
  format: ShareFormat;
}

async function shareForReview(): Promise<void> {
  const editor = vscode.window.activeTextEditor;
  const filePath = editor && relativeFilePath(editor.document.uri);
  if (!editor || !filePath || path.extname(filePath).toLowerCase() !== '.qmd') {
    vscode.window.showErrorMessage('Open a QMD file in the first workspace folder to share it for review.');
    return;
  }
  const document = editor.document;
  if (document.isDirty) {
    const choice = await vscode.window.showWarningMessage(
      'Save the QMD file before making a review copy?',
      { modal: true },
      'Save'
    );
    if (choice !== 'Save' || !await document.save()) {
      return;
    }
  }
  // The copy is rendered from the store on disk: it must match what is shown.
  if (!await ensureStoreCurrent()) {
    return;
  }
  const choice = await vscode.window.showQuickPick<ShareChoice>([
    {
      label: 'Word document (.docx)',
      detail: 'Reviewers reply with Word comments, which you can import back.',
      format: 'docx'
    },
    {
      label: 'Web page (.html)',
      detail: 'A single read-only file with the comments beside the text, to email or upload.',
      format: 'html'
    }
  ], { placeHolder: 'Share a review copy as…' });
  if (!choice) {
    return;
  }
  const format = choice.format;
  const sourcePath = document.uri.fsPath;
  const directory = path.dirname(sourcePath);
  const outputName = reviewCopyName(
    sourcePath,
    format,
    new Date(),
    name => fs.existsSync(path.join(directory, name))
  );

  let output: string;
  try {
    output = await vscode.window.withProgress({
      location: vscode.ProgressLocation.Notification,
      title: `Collab Comments: Rendering ${outputName}`,
      cancellable: true
    }, (_, cancellation) => renderReviewCopy(sourcePath, format, outputName, cancellation));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    shareOutput.appendLine(`Rendering ${outputName} failed: ${message}`);
    shareOutput.show(true);
    vscode.window.showErrorMessage(`The review copy was not created: ${message}`);
    return;
  }

  const report = parseShareReport(output);
  const candidates = [
    report.outputFile && path.resolve(directory, report.outputFile),
    report.outputFile && workspaceFolder && path.resolve(workspaceFolder.uri.fsPath, report.outputFile),
    path.join(directory, outputName)
  ].filter((candidate): candidate is string => Boolean(candidate));
  const outputPath = candidates.find(candidate => fs.existsSync(candidate));
  logShareReport(outputName, report, filePath);
  if (!outputPath) {
    shareOutput.show(true);
    vscode.window.showErrorMessage(`Quarto finished, but ${outputName} could not be found.`);
    return;
  }

  const problems = report.storeProblems.length > 0 || !report.summary;
  const leftOut = report.skipped.length > 0
    || (report.summary !== undefined && report.summary.included < report.summary.total);
  const description = report.storeProblems.length > 0
    ? `The comments could not be read, so it contains none: ${report.storeProblems.join('; ')}.`
    : describeShareReport(report, format);
  const message = `Saved ${path.basename(outputPath)}. ${description}`;
  const actions = ['Open', 'Show in Folder', ...(problems || leftOut ? ['Show Details'] : [])];
  const selected = problems
    ? await vscode.window.showWarningMessage(message, ...actions)
    : await vscode.window.showInformationMessage(message, ...actions);
  if (selected === 'Open') {
    await vscode.env.openExternal(vscode.Uri.file(outputPath));
  } else if (selected === 'Show in Folder') {
    await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(outputPath));
  } else if (selected === 'Show Details') {
    shareOutput.show(true);
  }
}

async function renderReviewCopy(
  sourcePath: string,
  format: ShareFormat,
  outputName: string,
  cancellation: vscode.CancellationToken
): Promise<string> {
  const directory = path.dirname(sourcePath);
  const inspect = await runQuarto(['inspect', sourcePath], {
    label: 'Quarto inspect',
    maxStdoutBytes: MAX_SHARE_OUTPUT_BYTES,
    maxStderrBytes: MAX_PANDOC_STDERR_BYTES,
    cancelledMessage: 'Sharing for review was cancelled.',
    cwd: directory
  }, cancellation);
  let inspected: unknown;
  try {
    inspected = JSON.parse(inspect.stdout) as unknown;
  } catch {
    throw new Error('Quarto inspect returned invalid JSON.');
  }
  const args = ['render', sourcePath, '--to', format, '--output', outputName];
  if (format === 'html') {
    // One self-contained file that can be emailed, scripts included.
    args.push('-M', 'embed-resources:true');
  }
  // A document that already lists the filter runs it itself; adding the
  // bundled copy as well would export every comment twice.
  if (!documentUsesCollabFilter(inspected)) {
    args.push('--lua-filter', bundledFilterPath);
  }
  shareOutput.appendLine(`quarto ${args.join(' ')}`);
  const result = await runQuarto(args, {
    label: 'Quarto render',
    maxStdoutBytes: MAX_SHARE_OUTPUT_BYTES,
    maxStderrBytes: MAX_SHARE_OUTPUT_BYTES,
    cancelledMessage: 'Sharing for review was cancelled.',
    cwd: directory,
    // Turns on the copy's comments for this render only; the source is untouched.
    env: {
      ...process.env,
      [SHARE_ENVIRONMENT_VARIABLE]: format,
      [REVIEWER_NOTE_ENVIRONMENT_VARIABLE]: vscode.workspace.getConfiguration('commentTracker')
        .get<boolean>('shareReviewerNote', true) ? '1' : '0'
    }
  }, cancellation);
  return `${result.stdout}\n${result.stderr}`;
}

function logShareReport(outputName: string, report: ReturnType<typeof parseShareReport>, filePath: string): void {
  shareOutput.appendLine(`${outputName}:`);
  for (const problem of report.storeProblems) {
    shareOutput.appendLine(`  Comments not read: ${problem}`);
  }
  if (report.summary) {
    const { included, total, hiddenResolved } = report.summary;
    shareOutput.appendLine(`  Included ${included} of ${total} comments; ${hiddenResolved} resolved not included.`);
  } else {
    shareOutput.appendLine('  The collab-comments filter printed no summary.');
  }
  for (const skipped of report.skipped) {
    const comment = commentStore.comments.find(item => item.id === skipped.commentId && item.filePath === filePath);
    const text = comment ? ` "${comment.text.replace(/\s+/g, ' ').slice(0, 60)}"` : '';
    shareOutput.appendLine(`  Left out: line ${skipped.line}${text}: ${skipped.reason}`);
  }
}

async function importCommentsFromWord(): Promise<void> {
  const target = wordImportTarget();
  if (!target || !await ensureStoreCurrent()) {return;}
  const selected = await vscode.window.showOpenDialog({
    canSelectFiles: true,
    canSelectFolders: false,
    canSelectMany: false,
    filters: { word: ['docx'] },
    openLabel: 'Import Word comments'
  });
  if (!selected?.[0]) {return;}
  const docxPath = selected[0].fsPath;
  let stat: fs.Stats;
  try {
    stat = fs.statSync(docxPath);
  } catch (error) {
    vscode.window.showErrorMessage(`Could not read the selected Word document: ${String(error)}`);
    return;
  }
  if (path.extname(docxPath).toLowerCase() !== '.docx' || !stat.isFile() || stat.size > MAX_DOCX_BYTES) {
    vscode.window.showErrorMessage(`Select a readable .docx file no larger than ${MAX_DOCX_BYTES} bytes.`);
    return;
  }
  let pandoc: QuartoResult;
  try {
    pandoc = await vscode.window.withProgress({
      location: vscode.ProgressLocation.Notification,
      title: 'Collab Comments: Reading Word comments',
      cancellable: true
    }, (_, cancellation) => runQuartoPandoc(docxPath, cancellation));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    wordImportOutput.appendLine(`Pandoc read failed: ${message}`);
    wordImportOutput.show(true);
    vscode.window.showErrorMessage(`Word comments were not imported: ${message}`);
    return;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(pandoc.stdout) as unknown;
  } catch {
    wordImportOutput.appendLine('Pandoc returned invalid JSON; no comments were imported.');
    wordImportOutput.show(true);
    vscode.window.showErrorMessage('Quarto Pandoc returned invalid JSON; no comments were imported.');
    return;
  }
  const importTimestamp = new Date().toISOString();
  const extracted = extractWordComments(parsed, importTimestamp);
  const candidates = prepareWordImport(extracted, target.source, target.filePath, commentStore, importTimestamp);
  const suggestionCandidates = prepareWordSuggestions(
    extractWordSuggestions(parsed, importTimestamp), target.source, target.filePath, commentStore);
  const previewStore = wordImportStoreFingerprint(commentStore, target.filePath);
  const previewSourceHash = sourceHash(target.source);
  const summary = candidateSummary(candidates);
  for (const candidate of candidates) {
    if (candidate.kind === 'ambiguous' || candidate.kind === 'conflict' || candidate.kind === 'invalid') {
      wordImportOutput.appendLine(`${candidate.kind}: ${candidate.reason}`);
    }
  }
  for (const candidate of suggestionCandidates) {
    if (candidate.kind === 'skipped') {
      wordImportOutput.appendLine(`skipped edit${candidate.text ? ` "${candidate.text}"` : ''}: ${candidate.reason}`);
    }
  }
  const newSuggestions = suggestionCandidates.filter((candidate): candidate is Extract<SuggestionCandidate, { kind: 'new' }> =>
    candidate.kind === 'new');
  const skippedSuggestions = suggestionCandidates.filter(candidate => candidate.kind === 'skipped').length;
  const unchangedSuggestions = suggestionCandidates.filter(candidate => candidate.kind === 'unchanged').length;
  const safe = candidates.filter((candidate): candidate is Extract<WordImportCandidate, { kind: 'new' | 'changed' | 'reply' }> =>
    candidate.kind === 'new' || candidate.kind === 'changed' || candidate.kind === 'reply');
  const skippedCount = summary.ambiguous + summary.conflict + summary.invalid + skippedSuggestions;
  if (safe.length === 0 && newSuggestions.length === 0) {
    vscode.window.showInformationMessage(`No Word changes to import. ${summary.unchanged + unchangedSuggestions} unchanged; ${skippedCount} skipped.`);
    if (skippedCount > 0) {wordImportOutput.show(true);}
    return;
  }
  type ImportChoice = vscode.QuickPickItem & ({ candidate: typeof safe[number] } | { suggestion: typeof newSuggestions[number] });
  const items: ImportChoice[] = [
    ...safe.map(candidate => ({
      label: describeWordCandidate(candidate),
      description: candidate.wordComment.selectedText.slice(0, 120),
      detail: candidate.kind === 'changed' ? candidate.replyText.slice(0, 240) : candidate.wordComment.text.slice(0, 240),
      picked: true,
      candidate
    })),
    ...newSuggestions.map(suggestion => ({
      label: `Suggestion · line ${suggestion.comment.range.start.line + 1} · ${suggestion.comment.author}`,
      description: `“${suggestion.suggestion.previousText.slice(0, 80)}” → “${suggestion.suggestion.newText.slice(0, 80)}”`,
      picked: true,
      suggestion
    }))
  ];
  const choices = await vscode.window.showQuickPick(items, { canPickMany: true,
    placeHolder: `${summary.new} new, ${summary.changed} changed, ${summary.reply} replies and ${newSuggestions.length} suggested edits are safe to import${skippedCount ? `; ${skippedCount} skipped (see output)` : ''}` });
  if (!choices?.length) {return;}
  const accepted = choices.flatMap(choice => 'candidate' in choice ? [choice.candidate] : []);
  const acceptedSuggestions = choices.flatMap(choice => 'suggestion' in choice ? [choice.suggestion] : []);
  const acceptedCount = accepted.length + acceptedSuggestions.length;
  const acceptedSummary = candidateSummary(accepted);
  const confirmed = await vscode.window.showWarningMessage(
    `Import ${acceptedCount} selected Word change${acceptedCount === 1 ? '' : 's'}? This will not edit QMD source; suggested edits are applied only when you choose Apply.`,
    { modal: true },
    'Import'
  );
  if (confirmed !== 'Import') {return;}

  // Do not apply a preview calculated from stale source or a changed store.
  if (!await ensureStoreCurrent()) {return;}
  const refreshed = readWordImportTarget(target.uri);
  if (!refreshed || refreshed.filePath !== target.filePath || sourceHash(refreshed.source) !== previewSourceHash || wordImportStoreFingerprint(commentStore, target.filePath) !== previewStore) {
    vscode.window.showWarningMessage('The QMD file or comments store changed during review. Import was cancelled; run it again for a fresh preview.');
    return;
  }
  const next = structuredClone(commentStore);
  const created = new Map<string, CommentData>();
  for (const candidate of accepted) {
    if (candidate.kind === 'new') {
      const comment = structuredClone(candidate.comment);
      next.comments.push(comment);
      created.set(candidate.wordComment.wordId, comment);
    }
  }
  for (const candidate of accepted) {
    if (candidate.kind === 'new') {
      continue;
    } else if (candidate.kind === 'reply') {
      const target = candidate.existingId === undefined
        ? created.get(candidate.parentWordId)
        : next.comments.find(comment => comment.id === candidate.existingId);
      // A reply to a new Word comment that was not selected has nowhere to go.
      if (!target) {
        if (candidate.existingId === undefined) {continue;}
        vscode.window.showWarningMessage('The comments store changed during review. Import was cancelled; run it again for a fresh preview.');
        return;
      }
      if (target.replies.some(reply => reply.author === candidate.reply.author
        && canonicalWordText(reply.text) === canonicalWordText(candidate.reply.text))) {
        continue;
      }
      const replyTimestamp = appendSafeThreadTimestamp(target, candidate.reply.timestamp);
      if (!replyTimestamp) {
        vscode.window.showWarningMessage('Word import was cancelled because the selected replies cannot be ordered safely after existing thread activity.');
        return;
      }
      target.replies.push({ ...candidate.reply, timestamp: replyTimestamp });
    } else {
      const existing = next.comments.find(comment => comment.id === candidate.existingId);
      if (!existing) {
        vscode.window.showWarningMessage('The comments store changed during review. Import was cancelled; run it again for a fresh preview.');
        return;
      }
      if (existing.replies.some(reply => reply.author === candidate.replyAuthor
        && canonicalWordText(reply.text) === canonicalWordText(candidate.replyText))) {
        continue;
      }
      // Multiple Word comments may reconcile semantically to one local thread.
      // Allocate against the evolving clone so every accepted reply remains
      // strictly ordered and an exhausted timestamp range aborts atomically.
      const replyTimestamp = appendSafeThreadTimestamp(existing, candidate.replyTimestamp);
      if (!replyTimestamp) {
        vscode.window.showWarningMessage('Word import was cancelled because the selected replies cannot be ordered safely after existing thread activity.');
        return;
      }
      existing.replies.push({ id: randomUUID(), author: candidate.replyAuthor,
        timestamp: replyTimestamp, text: candidate.replyText });
    }
  }
  for (const suggestion of acceptedSuggestions) {
    next.comments.push(structuredClone(suggestion.comment));
  }
  const previous = commentStore;
  commentStore = next;
  if (!persistComments()) {
    commentStore = previous;
    await restoreAllThreads();
    return;
  }
  wordImportOutput.appendLine(`Imported ${acceptedCount} selected change(s): ${acceptedSummary.new} new, ${acceptedSummary.changed} changed, ${acceptedSummary.reply} replies, ${acceptedSuggestions.length} suggested edits; ${summary.unchanged + unchangedSuggestions} unchanged in the reviewed document.`);
  vscode.window.showInformationMessage(`Imported ${acceptedCount} Word change${acceptedCount === 1 ? '' : 's'}.${skippedCount ? ` ${skippedCount} skipped; see the Word Import output.` : ''}`);
}

function describeFeedbackCandidate(candidate: Extract<FeedbackCandidate, { kind: 'new' | 'reply' }>): vscode.QuickPickItem {
  if (candidate.kind === 'reply') {
    return { label: `Reply · ${candidate.reply.author}`, detail: candidate.reply.text.slice(0, 240) };
  }
  const line = candidate.comment.range.start.line + 1;
  if (candidate.comment.suggestion) {
    const { previousText, newText } = candidate.comment.suggestion;
    return { label: `Suggestion · line ${line} · ${candidate.comment.author}`,
      description: `“${previousText.slice(0, 80)}” → “${newText.slice(0, 80)}”` };
  }
  return { label: `New · line ${line} · ${candidate.comment.author}`,
    description: candidate.comment.selectedText?.slice(0, 120), detail: candidate.comment.text.slice(0, 240) };
}

/**
 * Imports a feedback file downloaded from a web review copy's reviewer mode.
 * Like the Word import it is additive only and never edits the QMD.
 */
async function importWebFeedback(): Promise<void> {
  const target = wordImportTarget();
  if (!target || !await ensureStoreCurrent()) {return;}
  const selected = await vscode.window.showOpenDialog({
    canSelectFiles: true,
    canSelectFolders: false,
    canSelectMany: false,
    filters: { feedback: ['json'] },
    openLabel: 'Import feedback'
  });
  if (!selected?.[0]) {return;}
  let raw: string;
  try {
    const stat = fs.statSync(selected[0].fsPath);
    if (!stat.isFile() || stat.size > MAX_FEEDBACK_BYTES) {
      vscode.window.showErrorMessage(`Select a feedback file no larger than ${MAX_FEEDBACK_BYTES} bytes.`);
      return;
    }
    raw = fs.readFileSync(selected[0].fsPath, 'utf8');
  } catch (error) {
    vscode.window.showErrorMessage(`Could not read the feedback file: ${String(error)}`);
    return;
  }
  const importTimestamp = new Date().toISOString();
  const parsed = parseFeedbackFile(raw, importTimestamp);
  if (!parsed.file) {
    vscode.window.showErrorMessage(`No feedback was imported. ${parsed.error ?? ''}`);
    return;
  }
  webFeedbackOutput.appendLine(`Web feedback from ${parsed.file.reviewer}${parsed.file.title ? ` on "${parsed.file.title}"` : ''}:`);
  if (parsed.file.reviewId !== reviewCopyId(target.source)) {
    webFeedbackOutput.appendLine('  The QMD has changed since this review copy was made; selections are matched against the current text.');
  }
  for (const problem of parsed.invalid) {
    webFeedbackOutput.appendLine(`  skipped ${problem}`);
  }
  const candidates = prepareFeedbackImport(parsed.file, target.source, target.filePath, commentStore, importTimestamp);
  const previewStore = wordImportStoreFingerprint(commentStore, target.filePath);
  const previewSourceHash = sourceHash(target.source);
  for (const candidate of candidates) {
    if (candidate.kind === 'skipped') {
      const quoted = candidate.item && candidate.item.type !== 'reply' ? ` "${candidate.item.selection.text.slice(0, 80)}"` : '';
      webFeedbackOutput.appendLine(`  skipped ${candidate.item?.type ?? 'item'}${quoted}: ${candidate.reason}`);
    }
  }
  const skipped = parsed.invalid.length + candidates.filter(candidate => candidate.kind === 'skipped').length;
  const unchanged = candidates.filter(candidate => candidate.kind === 'unchanged').length;
  const safe = candidates.filter((candidate): candidate is Extract<FeedbackCandidate, { kind: 'new' | 'reply' }> =>
    candidate.kind === 'new' || candidate.kind === 'reply');
  if (safe.length === 0) {
    vscode.window.showInformationMessage(`No feedback to import. ${unchanged} already imported; ${skipped} skipped.`);
    if (skipped > 0) {webFeedbackOutput.show(true);}
    return;
  }
  const choices = await vscode.window.showQuickPick(
    safe.map(candidate => ({ ...describeFeedbackCandidate(candidate), picked: true, candidate })),
    { canPickMany: true, placeHolder: `${safe.length} feedback item${safe.length === 1 ? '' : 's'} from ${parsed.file.reviewer} can be imported${skipped ? `; ${skipped} skipped (see output)` : ''}` }
  );
  if (!choices?.length) {return;}
  const confirmed = await vscode.window.showWarningMessage(
    `Import ${choices.length} feedback item${choices.length === 1 ? '' : 's'}? This will not edit QMD source; suggested edits are applied only when you choose Apply.`,
    { modal: true },
    'Import'
  );
  if (confirmed !== 'Import') {return;}
  if (!await ensureStoreCurrent()) {return;}
  const refreshed = readWordImportTarget(target.uri);
  if (!refreshed || sourceHash(refreshed.source) !== previewSourceHash || wordImportStoreFingerprint(commentStore, target.filePath) !== previewStore) {
    vscode.window.showWarningMessage('The QMD file or comments store changed during review. Import was cancelled; run it again for a fresh preview.');
    return;
  }
  const next = structuredClone(commentStore);
  for (const { candidate } of choices) {
    if (candidate.kind === 'new') {
      next.comments.push(structuredClone(candidate.comment));
      continue;
    }
    const thread = next.comments.find(comment => comment.id === candidate.existingId);
    const when = thread && appendSafeThreadTimestamp(thread, candidate.reply.timestamp);
    if (!thread || !when) {
      vscode.window.showWarningMessage('The comments store changed during review. Import was cancelled; run it again for a fresh preview.');
      return;
    }
    thread.replies.push({ ...candidate.reply, timestamp: when });
  }
  const previous = commentStore;
  commentStore = next;
  if (!persistComments()) {
    commentStore = previous;
    await restoreAllThreads();
    return;
  }
  webFeedbackOutput.appendLine(`  Imported ${choices.length} item(s); ${unchanged} already imported; ${skipped} skipped.`);
  vscode.window.showInformationMessage(`Imported ${choices.length} feedback item${choices.length === 1 ? '' : 's'} from ${parsed.file.reviewer}.${skipped ? ` ${skipped} skipped; see the output.` : ''}`);
}

class CommentsTreeProvider implements vscode.TreeDataProvider<CommentTreeItem> {
  private readonly changeEmitter = new vscode.EventEmitter<CommentTreeItem | undefined>();
  readonly onDidChangeTreeData = this.changeEmitter.event;

  refresh(): void {
    this.changeEmitter.fire(undefined);
  }

  getTreeItem(element: CommentTreeItem): vscode.TreeItem {
    return element;
  }

  getChildren(element?: CommentTreeItem): CommentTreeItem[] {
    if (!element) {
      return commentStore.comments
        .filter(comment => showResolvedComments || !comment.resolved)
        .sort((left, right) =>
          left.filePath.localeCompare(right.filePath)
          || left.range.start.line - right.range.start.line
        )
        .map(comment => CommentTreeItem.forComment(comment));
    }
    if (element.kind !== 'comment') {
      return [];
    }
    const activity = [
      ...element.comment.replies.map(reply => ({
        timestamp: reply.timestamp,
        item: CommentTreeItem.forReply(element.comment, reply)
      })),
      ...element.comment.trackedChanges.map(change => ({
        timestamp: change.timestamp,
        item: CommentTreeItem.forTrackedChange(element.comment, change)
      }))
    ].sort((left, right) => left.timestamp.localeCompare(right.timestamp));
    return [
      CommentTreeItem.forText(element.comment),
      ...activity.map(item => item.item)
    ];
  }
}

class CommentTreeItem extends vscode.TreeItem {
  private constructor(
    readonly comment: CommentData,
    readonly kind: 'comment' | 'text' | 'reply' | 'trackedChange',
    label: string,
    collapsibleState: vscode.TreeItemCollapsibleState,
    tooltip: string
  ) {
    super(label, collapsibleState);
    this.tooltip = tooltip;
    this.command = {
      command: 'comment-tracker.navigateToComment',
      title: 'Go to Comment',
      arguments: [comment]
    };
  }

  static forComment(comment: CommentData): CommentTreeItem {
    const item = new CommentTreeItem(
      comment,
      'comment',
      `${comment.filePath}:${comment.range.start.line + 1}`,
      vscode.TreeItemCollapsibleState.Expanded,
      `${comment.author} · ${new Date(comment.timestamp).toLocaleString()}\n\n${comment.text}`
    );
    item.contextValue = comment.resolved
      ? 'commentTrackerResolvedComment'
      : 'commentTrackerOpenComment';
    item.iconPath = new vscode.ThemeIcon(
      anchorConfidence.get(comment.id) === 'position'
        ? 'warning'
        : comment.resolved
          ? 'pass-filled'
          : 'comment-discussion'
    );
    if (comment.resolved) {
      item.description = 'Resolved';
    }
    return item;
  }

  static forText(comment: CommentData): CommentTreeItem {
    const item = new CommentTreeItem(
      comment,
      'text',
      `${comment.author}: ${comment.text}`,
      vscode.TreeItemCollapsibleState.None,
      new Date(comment.timestamp).toLocaleString()
    );
    return item;
  }

  static forReply(comment: CommentData, reply: CommentReplyData): CommentTreeItem {
    return new CommentTreeItem(
      comment,
      'reply',
      `${reply.author}: ${reply.text}`,
      vscode.TreeItemCollapsibleState.None,
      new Date(reply.timestamp).toLocaleString()
    );
  }

  static forTrackedChange(
    comment: CommentData,
    change: TrackedTextChangeData
  ): CommentTreeItem {
    const previous = change.previousText.replace(/\s+/g, ' ').trim() || '(empty)';
    const next = change.newText.replace(/\s+/g, ' ').trim() || '(empty)';
    const summary = `${previous.slice(0, 30)} → ${next.slice(0, 30)}`;
    return new CommentTreeItem(
      comment,
      'trackedChange',
      `Changed: ${summary}`,
      vscode.TreeItemCollapsibleState.None,
      `${change.author} · ${new Date(change.timestamp).toLocaleString()}`
    );
  }
}

export function deactivate(): void {
  if (saveTimeout) {
    clearTimeout(saveTimeout);
    persistComments(false);
  }
  if (reloadTimeout) {
    clearTimeout(reloadTimeout);
  }
  clearAllPendingTrackedChanges();
}
