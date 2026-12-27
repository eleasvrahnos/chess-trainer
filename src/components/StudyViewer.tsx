import type { DrawShape } from 'chessground/draw';
import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { boardInfo, dragToUci, isCaptureSan, turnOf } from '../lib/chess';
import { StudyWriteError, analysisUrl, canEditStudies, getToken, isNetworkError, startLogin } from '../lib/lichess';
import { getStudy } from '../lib/offline';
import { playSound } from '../lib/sound';
import { loadChapterSelection, useSettings } from '../lib/storage';
import { type StudyEditResult, addLineToStudy, isEditable, setCommentInStudy } from '../lib/studyEdit';
import {
  type Alternative,
  type Color,
  type LineMove,
  type Study,
  cleanComments,
  formatMoveLabel,
  lineToSan,
  nagSymbols,
} from '../lib/study';
import {
  type ViewEntry,
  branchTarget,
  draftMove,
  landingPly,
  lineStartingWith,
  linesPerMove,
  viewEntries,
} from '../lib/viewer';
import Board from './Board';
import ExplainPanel from './ExplainPanel';
import Icon from './Icon';
import MoveList from './MoveList';
import Toast, { type ToastMessage } from './Toast';

interface StudyViewerProps {
  studyId: string;
  chapterHint?: string;
  onLoaded: (study: Study) => void;
  onOpenSettings: () => void;
}

interface Notice {
  text: string;
  tone: 'good' | 'warn' | 'error';
  /** Logging in again (to allow editing) may fix it. */
  login?: boolean;
  /** Where to check the result on Lichess. */
  href?: string;
}

/** Unsaved moves or comment text, kept in this tab while logging in to Lichess. */
interface PendingEdit {
  studyId: string;
  chapterId: string;
  /** Study moves (UCI) up to the position being edited. */
  base: string[];
  /** New moves (UCI) played after it. */
  draft: string[];
  comment: string | null;
}

const PENDING_KEY = 'cot.pendingEdit';

/** Puts back the unsaved changes kept by "Log in to save", if they belong to this study. */
function takePendingEdit(study: Study): { cursor: { index: number; ply: number }; draft: LineMove[]; comment: string | null } | null {
  const raw = sessionStorage.getItem(PENDING_KEY);
  if (!raw) return null;
  sessionStorage.removeItem(PENDING_KEY);
  const p = JSON.parse(raw) as PendingEdit;
  if (p.studyId !== study.id) return null;
  const entries = viewEntries(study.chapters);
  const index = lineStartingWith(entries, p.chapterId, p.base);
  if (index < 0) return null;
  const entry = entries[index];
  let fen = p.base.length ? entry.line.moves[p.base.length - 1].fenAfter : entry.chapter.startFen;
  const draft: LineMove[] = [];
  for (const uci of p.draft) {
    const m = draftMove(fen, uci);
    if (!m) break;
    draft.push(m);
    fen = m.fenAfter;
  }
  return { cursor: { index, ply: p.base.length }, draft, comment: p.comment };
}

const opposite = (c: Color): Color => (c === 'white' ? 'black' : 'white');

/** Study moves store castling as king-takes-rook; also accept dropping the king on its castling square. */
function castlingDest(move: Alternative): string | null {
  if (!move.san.startsWith('O-O')) return null;
  return `${move.san.startsWith('O-O-O') ? 'c' : 'g'}${move.uci[1]}`;
}

function errorNotice(e: unknown): Notice {
  if (e instanceof StudyWriteError) return { tone: 'error', text: e.message, login: e.needsLogin };
  if (isNetworkError(e)) return { tone: 'error', text: "Couldn't reach Lichess. Check your connection and try again." };
  return { tone: 'error', text: e instanceof Error ? e.message : String(e) };
}

function LoginHint({ what }: { what: string }) {
  return (
    <p className="muted small">
      {getToken()
        ? 'Saving needs your permission for the app to edit your Lichess studies. Lichess asks once.'
        : 'Saving needs a Lichess login.'}{' '}
      Your {what} will still be here when you come back.
    </p>
  );
}

export default function StudyViewer({ studyId, chapterHint, onLoaded, onOpenSettings }: StudyViewerProps) {
  const settings = useSettings();
  const [study, setStudy] = useState<Study | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [cursor, setCursor] = useState<{ index: number; ply: number } | null>(null);
  const [flipped, setFlipped] = useState(false);
  // Moves played on the board that the study doesn't have yet, continuing from the cursor.
  const [draft, setDraft] = useState<LineMove[]>([]);
  // Text being typed for the current position's comment; null when not editing.
  const [commentDraft, setCommentDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [toast, setToast] = useState<ToastMessage | null>(null);

  const loaded = useEffectEvent((s: Study) => onLoaded(s));
  useEffect(() => {
    let cancelled = false;
    getStudy(studyId)
      .then((s) => {
        if (cancelled) return;
        setStudy(s);
        loaded(s);
        const pending = takePendingEdit(s);
        if (pending) {
          setCursor(pending.cursor);
          setDraft(pending.draft);
          setCommentDraft(pending.comment);
          setNotice(
            canEditStudies()
              ? { tone: 'good', text: "You're logged in and can save now. Your unsaved changes are below." }
              : { tone: 'error', text: "Logging in didn't finish, so saving still isn't allowed.", login: true },
          );
        }
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        setError(
          isNetworkError(e)
            ? "You're offline and this study isn't saved on this device yet. Open it once while online."
            : e instanceof Error
              ? e.message
              : String(e),
        );
      });
    return () => {
      cancelled = true;
    };
  }, [studyId]);

  const entries = useMemo(() => (study ? viewEntries(study.chapters) : []), [study]);
  // Start at the linked chapter, else the first chapter selected for training, else the first one with moves.
  const startIndex = useMemo(() => {
    const selected = loadChapterSelection(studyId) ?? [];
    const byHint = entries.findIndex((e) => e.chapter.id === chapterHint);
    if (byHint >= 0) return byHint;
    return Math.max(0, entries.findIndex((e) => selected.includes(e.chapter.id)));
  }, [entries, chapterHint, studyId]);

  const { index, ply } = cursor ?? { index: startIndex, ply: 0 };
  const entry = entries[index];
  const moves = entry?.line.moves ?? [];
  const viewMove = ply > 0 ? moves[ply - 1] : undefined;
  const next = moves[ply];
  const fen = draft.at(-1)?.fenAfter ?? viewMove?.fenAfter ?? entry?.chapter.startFen ?? '';
  const { check, dests: legalDests } = useMemo(() => boardInfo(fen), [fen]);
  const comment = viewMove ? viewMove.comment : (entry?.chapter.intro ?? '');
  const chapterId = entry?.chapter.id;

  // Keep the chapter in the URL, so a reload comes back to it.
  useEffect(() => {
    if (chapterId) history.replaceState(null, '', `#/view/${studyId}?ch=${chapterId}`);
  }, [studyId, chapterId]);

  /** Drops unsaved moves and comment text, asking first if that would lose work. */
  const leaveEdits = () => {
    const dirty = draft.length > 0 || (commentDraft !== null && commentDraft.trim() !== comment.trim());
    if (dirty && !confirm('Discard your unsaved changes?')) return false;
    setDraft([]);
    setCommentDraft(null);
    setNotice(null);
    return true;
  };

  const go = (i: number, p: number, sound = false) => {
    const e = entries[i];
    if (!e || !leaveEdits()) return;
    const target = Math.max(0, Math.min(p, e.line.moves.length));
    if (sound && settings.sound && target > 0) playSound(isCaptureSan(e.line.moves[target - 1].san) ? 'capture' : 'move');
    setCursor({ index: i, ply: target });
  };
  const step = (delta: number) => {
    if (draft.length) {
      if (delta < 0) setDraft(draft.slice(0, -1));
      return;
    }
    go(index, ply + delta, delta === 1);
  };
  const toLine = (i: number) => {
    if (i >= 0 && i < entries.length) go(i, landingPly(entry, entries[i]));
  };
  const playStudyMove = (uci: string) => {
    const i = branchTarget(entries, index, ply, uci);
    if (i >= 0) go(i, ply + 1, true);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target;
      if (t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement) return;
      if (e.metaKey || e.ctrlKey || e.altKey || document.querySelector('dialog[open]') || !entry) return;
      const k = e.key;
      if (k === 'ArrowLeft') step(-1);
      else if (k === 'ArrowRight') step(1);
      else if (k === 'ArrowUp' || k === 'Home') go(index, 0);
      else if (k === 'ArrowDown' || k === 'End') go(index, moves.length);
      else if (k === 'n') toLine(index + 1);
      else if (k === 'p') toLine(index - 1);
      else if (k === 'f') setFlipped((f) => !f);
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  // The comment box grows to fit its text (up to a max-height in CSS), so a long comment is fully visible when editing.
  const commentBox = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = commentBox.current;
    if (!el) return;
    el.style.height = 'auto';
    // scrollHeight leaves out the borders, which the border-box height includes.
    el.style.height = `${el.scrollHeight + el.offsetHeight - el.clientHeight}px`;
  }, [commentDraft]);

  if (error) {
    return (
      <div className="page">
        <div className="card">
          <p className="error">{error}</p>
          <a className="btn btn-secondary" href={`#/study/${studyId}`}>
            Back
          </a>
        </div>
      </div>
    );
  }
  if (!study) return <p className="muted center page">Loading study…</p>;
  if (!entry) {
    return (
      <div className="empty-state">
        <p>This study has no moves to look through.</p>
        <a className="btn btn-primary" href={`#/study/${studyId}`}>
          Back
        </a>
      </div>
    );
  }

  const { chapter, line } = entry;
  const editable = isEditable(study, chapter);
  const canSave = canEditStudies();
  const side: Color = settings.side === 'white' || settings.side === 'black' ? settings.side : chapter.orientation;
  const orientation = flipped ? opposite(side) : side;
  const chapterEntries = entries.filter((e) => e.chapter.id === chapter.id);
  const lineNumber = chapterEntries.indexOf(entry) + 1;
  const options = draft.length ? [] : (next?.options ?? []);
  const counts = linesPerMove(entries, index, ply);

  /**
   * Shows the study as Lichess now has it, on the line starting with `path` (or `fallback` if that line isn't there).
   * Returns the line for `path` if it's there.
   */
  const showSaved = (
    result: StudyEditResult,
    path: string[],
    p: number,
    fallback?: { path: string[]; ply: number },
  ): ViewEntry | null => {
    if (!result.study) return null;
    const fresh = viewEntries(result.study.chapters);
    const i = lineStartingWith(fresh, chapter.id, path);
    const j = i < 0 && fallback ? lineStartingWith(fresh, chapter.id, fallback.path) : -1;
    setStudy(result.study);
    onLoaded(result.study);
    setCursor(i >= 0 ? { index: i, ply: p } : j >= 0 ? { index: j, ply: fallback!.ply } : { index: 0, ply: 0 });
    return i >= 0 ? fresh[i] : null;
  };

  /** Success is only reported once the study downloaded again from Lichess shows the change. */
  const confirmSaved = (text: string) => {
    setNotice({ tone: 'good', text, href: chapter.url });
    setToast({ id: Date.now(), text, href: chapter.url });
  };
  const notConfirmed = (result: StudyEditResult) =>
    setNotice({
      tone: 'warn',
      href: chapter.url,
      text: result.study
        ? "Lichess accepted the save, but the change isn't in the study when downloaded again. Check the chapter on Lichess."
        : "Lichess accepted the save, but the study couldn't be downloaded again to check it. Check the chapter on Lichess.",
    });

  /** Keeps unsaved changes in this tab, then goes to Lichess to allow editing. */
  const loginToSave = () => {
    const pending: PendingEdit = {
      studyId: study.id,
      chapterId: chapter.id,
      base: moves.slice(0, ply).map((m) => m.uci),
      draft: draft.map((m) => m.uci),
      comment: commentDraft,
    };
    sessionStorage.setItem(PENDING_KEY, JSON.stringify(pending));
    void startLogin();
  };

  const saveDraft = async () => {
    const base = moves.slice(0, ply).map((m) => m.uci);
    const path = [...base, ...draft.map((m) => m.uci)];
    const added = lineToSan(draft);
    setSaving(true);
    setNotice(null);
    try {
      const result = await addLineToStudy(study.id, chapter.id, path);
      const saved = showSaved(result, path, path.length, { path: base, ply });
      // Unconfirmed saves keep the new moves on the board, so nothing is lost.
      if (saved || !result.changed) setDraft([]);
      if (!result.changed) setNotice({ tone: 'good', text: 'Those moves are already in the study.', href: chapter.url });
      else if (saved) confirmSaved(`Saved ${added} to Lichess.`);
      else notConfirmed(result);
    } catch (e) {
      setNotice(errorNotice(e));
    } finally {
      setSaving(false);
    }
  };

  const saveComment = async () => {
    if (commentDraft === null) return;
    setSaving(true);
    setNotice(null);
    try {
      const result = await setCommentInStudy(study.id, chapter.id, moves.slice(0, ply).map((m) => m.uci), commentDraft);
      const saved = showSaved(result, line.moves.map((m) => m.uci), ply);
      const onLichess = saved && (ply > 0 ? saved.line.moves[ply - 1].comment : saved.chapter.intro);
      const confirmed = onLichess === cleanComments([commentDraft]).text;
      // An unconfirmed save keeps the text in the editor, so nothing is lost.
      if (confirmed || !result.changed) setCommentDraft(null);
      if (!result.changed) setNotice({ tone: 'good', text: 'The comment was already like that.', href: chapter.url });
      else if (confirmed) confirmSaved('Comment saved to Lichess.');
      else notConfirmed(result);
    } catch (e) {
      setNotice(errorNotice(e));
    } finally {
      setSaving(false);
    }
  };

  // In studies you can edit, any legal move can be played: study moves switch lines, others start new moves to save.
  // Otherwise only the study's moves can be played.
  let dests = legalDests;
  if (!editable) {
    dests = new Map();
    for (const o of options) {
      const from = o.uci.slice(0, 2);
      const tos = dests.get(from) ?? [];
      tos.push(o.uci.slice(2, 4));
      const castle = castlingDest(o);
      if (castle) tos.push(castle);
      dests.set(from, tos);
    }
  }
  const onMove = (from: string, to: string) => {
    const uci = dragToUci(fen, from, to, options.find((o) => o.uci.startsWith(from + to))?.uci);
    if (!uci) return;
    if (options.some((o) => o.uci === uci)) {
      playStudyMove(uci);
      return;
    }
    const m = editable && !saving ? draftMove(fen, uci) : null;
    if (!m) return;
    if (settings.sound) playSound(isCaptureSan(m.san) ? 'capture' : 'move');
    setCommentDraft(null);
    setNotice(null);
    setDraft([...draft, m]);
  };

  const shapes = (draft.length ? [] : viewMove ? viewMove.shapes : chapter.introShapes) as DrawShape[];
  const sideToMove = turnOf(fen) === 'white' ? 'White' : 'Black';
  const trainable = study.chapters.filter((c) => c.lines.length);
  const listMoves = draft.length ? [...moves.slice(0, ply), ...draft] : moves;
  const canComment = editable && !draft.length;
  const positionLabel = viewMove ? formatMoveLabel(viewMove, true) : 'the chapter start';

  return (
    <div className="trainer viewer">
      <div className="trainer-board">
        <div className={`board-wrap board-theme-${settings.boardTheme}`}>
          <Board
            fen={fen}
            orientation={orientation}
            turnColor={turnOf(fen)}
            movableColor={dests.size ? turnOf(fen) : undefined}
            dests={dests}
            lastMove={draft.length ? [draft.at(-1)!.from, draft.at(-1)!.to] : viewMove ? [viewMove.from, viewMove.to] : undefined}
            check={check}
            shapes={shapes}
            showDests={settings.showDests}
            animationMs={settings.animationMs}
            onMove={onMove}
          />
        </div>
      </div>

      <aside className="trainer-panel">
        {trainable.length > 1 && (
          <select
            className="viewer-chapter"
            value={chapter.id}
            aria-label="Chapter"
            onChange={(e) => go(entries.findIndex((x) => x.chapter.id === e.target.value), 0)}
          >
            {trainable.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        )}

        <div className="line-header">
          <div>
            <div className="line-chapter">
              Line {lineNumber} of {chapterEntries.length}
            </div>
            <div className="muted small">
              {trainable.length > 1 ? '' : `${chapter.name} · `}Ends after {formatMoveLabel(line.moves[line.moves.length - 1], true)}
            </div>
          </div>
        </div>

        <div className="controls">
          <button className="icon-btn" title="Previous line (p)" onClick={() => toLine(index - 1)} disabled={index === 0}>
            <Icon name="skipPrev" />
          </button>
          <button className="icon-btn" title="Start of line (↑)" onClick={() => go(index, 0)} disabled={ply === 0 && !draft.length}>
            <Icon name="first" />
          </button>
          <button className="icon-btn" title={draft.length ? 'Undo (←)' : 'Back (←)'} onClick={() => step(-1)} disabled={ply === 0 && !draft.length}>
            <Icon name="prev" />
          </button>
          <button className="icon-btn" title="Forward (→)" onClick={() => step(1)} disabled={!next || draft.length > 0}>
            <Icon name="next" />
          </button>
          <button className="icon-btn" title="End of line (↓)" onClick={() => go(index, moves.length)} disabled={!next || draft.length > 0}>
            <Icon name="last" />
          </button>
          <button className="icon-btn" title="Flip board (f)" onClick={() => setFlipped((f) => !f)}>
            <Icon name="flip" />
          </button>
          <button className="icon-btn" title="Next line (n)" onClick={() => toLine(index + 1)} disabled={index === entries.length - 1}>
            <Icon name="skipNext" />
          </button>
        </div>

        {draft.length > 0 ? (
          <section className="card branches draft-card">
            <h3>New moves · not saved yet</h3>
            <p className="draft-moves">{lineToSan(draft)}</p>
            <div className="edit-actions">
              <button className="btn btn-small btn-ghost" onClick={() => step(-1)} disabled={saving}>
                Undo
              </button>
              <button
                className="btn btn-small btn-ghost"
                onClick={() => {
                  setDraft([]);
                  setNotice(null);
                }}
                disabled={saving}
              >
                Discard
              </button>
              {canSave ? (
                <button className="btn btn-small btn-primary" onClick={() => void saveDraft()} disabled={saving}>
                  {saving ? 'Saving…' : 'Save to Lichess'}
                </button>
              ) : (
                <button className="btn btn-small btn-primary" onClick={loginToSave}>
                  Log in to save
                </button>
              )}
            </div>
            {!canSave && <LoginHint what="new moves" />}
          </section>
        ) : (
          <section className="card branches">
            {next ? (
              <>
                <h3>
                  {options.length > 1 ? `${options.length} study moves` : 'Study move'} · {sideToMove} to play
                </h3>
                <div className="branch-moves">
                  {options.map((o) => {
                    const n = counts.get(o.uci) ?? 0;
                    return (
                      <button
                        key={o.uci}
                        className={`branch-move${o.uci === next.uci ? ' active' : ''}`}
                        onClick={() => playStudyMove(o.uci)}
                        title={o.uci === next.uci ? 'Next move in this line' : 'Switch to this line'}
                      >
                        {formatMoveLabel({ san: o.san, color: next.color, moveNumber: next.moveNumber }, true)}
                        <span className="muted">
                          {n} line{n === 1 ? '' : 's'}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </>
            ) : (
              <p className="muted small">
                End of this line.{' '}
                {index < entries.length - 1 && (
                  <button className="link-btn" onClick={() => toLine(index + 1)}>
                    Next line
                  </button>
                )}
              </p>
            )}
            {editable && (
              <p className="muted small edit-hint">
                {next ? 'Play a different move on the board to add it to the study.' : 'Play a move on the board to continue this line.'}
              </p>
            )}
          </section>
        )}

        {notice && (
          <p className={`small notice ${notice.tone}`} role="status">
            {notice.tone === 'good' && <Icon name="check" size={14} />}
            <span>
              {notice.text}
              {notice.login && (
                <>
                  {' '}
                  <button className="link-btn" onClick={loginToSave}>
                    Log in again
                  </button>
                </>
              )}
              {notice.href && (
                <>
                  {' '}
                  <a href={notice.href} target="_blank" rel="noreferrer">
                    Open on Lichess
                  </a>
                </>
              )}
            </span>
          </p>
        )}

        <MoveList
          moves={listMoves}
          shown={listMoves.length}
          current={ply + draft.length}
          side={side}
          onSelect={(p) => {
            if (!draft.length || p <= ply) go(index, p);
          }}
          showBranches
          newFrom={draft.length ? ply : undefined}
        />

        {commentDraft !== null ? (
          <section className="comment card comment-edit">
            <h3>{viewMove ? `Comment on ${positionLabel}` : 'Chapter introduction'}</h3>
            <textarea
              ref={commentBox}
              value={commentDraft}
              onChange={(e) => setCommentDraft(e.target.value)}
              rows={4}
              aria-label="Comment"
              autoFocus
              disabled={saving}
            />
            {(viewMove ? viewMove.shapes : chapter.introShapes).length > 0 && (
              <p className="muted small">The arrows and circles drawn here are kept.</p>
            )}
            <div className="edit-actions">
              <button className="btn btn-small btn-ghost" onClick={() => setCommentDraft(null)} disabled={saving}>
                Cancel
              </button>
              {canSave ? (
                <button className="btn btn-small btn-primary" onClick={() => void saveComment()} disabled={saving}>
                  {saving ? 'Saving…' : 'Save to Lichess'}
                </button>
              ) : (
                <button className="btn btn-small btn-primary" onClick={loginToSave}>
                  Log in to save
                </button>
              )}
            </div>
            {!canSave && <LoginHint what="comment" />}
          </section>
        ) : !draft.length && (comment || (!viewMove && chapter.opening)) ? (
          <section className="comment card">
            <div className="comment-head">
              {viewMove ? (
                <h3>
                  {formatMoveLabel(viewMove, true)}
                  {nagSymbols(viewMove.nags)}
                </h3>
              ) : (
                chapter.opening && <h3>{chapter.opening}</h3>
              )}
              {canComment && (
                <button className="link-btn small" onClick={() => setCommentDraft(comment)}>
                  Edit
                </button>
              )}
            </div>
            {comment && <p>{comment}</p>}
          </section>
        ) : (
          canComment && (
            <button className="link-btn small add-comment" onClick={() => setCommentDraft('')}>
              + Add a comment on {positionLabel}
            </button>
          )
        )}

        {viewMove && !draft.length && (
          <ExplainPanel
            key={`${line.id}-${ply}`}
            studyName={study.name}
            chapterName={chapter.name}
            opening={chapter.opening}
            moves={moves}
            index={ply - 1}
            userPlaysThisMove={viewMove.color === side}
            onOpenSettings={onOpenSettings}
          />
        )}

        <div className="links">
          <a href={analysisUrl(fen, orientation)} target="_blank" rel="noreferrer">
            <Icon name="analysis" size={16} /> Analyze on Lichess
          </a>
          {chapter.url && (
            <a href={chapter.url} target="_blank" rel="noreferrer">
              <Icon name="external" size={16} /> Open chapter
            </a>
          )}
        </div>
      </aside>

      <Toast toast={toast} onClose={() => setToast(null)} />
    </div>
  );
}
