import type { DrawShape } from 'chessground/draw';
import { useEffect, useEffectEvent, useMemo, useReducer, useState } from 'react';
import { boardInfo, dragToUci, isCaptureSan, turnOf, uciToSan } from '../lib/chess';
import { StudyWriteError, analysisUrl, canEditStudies, getToken, isNetworkError, startLogin } from '../lib/lichess';
import { playSound } from '../lib/sound';
import { recordLineResult, useSettings } from '../lib/storage';
import { addLineToStudy, isEditable } from '../lib/studyEdit';
import { lineStartingWith, viewEntries } from '../lib/viewer';
import { type Color, type LineMove, type Study, formatMoveLabel, nagSymbols } from '../lib/study';
import {
  type SessionLine,
  currentLine,
  expectedMove,
  initTrainer,
  isAutoTurn,
  isLineComplete,
  isUserMove,
  isUserTurn,
  judgeMove,
  lineResult,
  orderLines,
  summarize,
  trainerReducer,
} from '../lib/trainer';
import Board from './Board';
import ExplainPanel from './ExplainPanel';
import Icon from './Icon';
import MoveList from './MoveList';
import ResultsDialog from './ResultsDialog';
import Toast, { type ToastMessage } from './Toast';

interface TrainerProps {
  study: Study;
  queue: SessionLine[];
  onExit: () => void;
  onOpenSettings: () => void;
}

const opposite = (c: Color): Color => (c === 'white' ? 'black' : 'white');

/** Castling is stored as king-takes-rook; draw hint arrows to the king's destination instead. */
function hintDest(move: LineMove): string {
  if (move.san.startsWith('O-O')) return `${move.san === 'O-O-O' ? 'c' : 'g'}${move.from[1]}`;
  return move.to;
}

export default function Trainer({ study, queue, onExit, onOpenSettings }: TrainerProps) {
  const settings = useSettings();
  const [state, dispatch] = useReducer(trainerReducer, queue, (q) => initTrainer(q));
  const [flipped, setFlipped] = useState(false);
  const [fadedSeq, setFadedSeq] = useState(-1);
  const [resultsClosed, setResultsClosed] = useState(false);
  const [toast, setToast] = useState<ToastMessage | null>(null);
  // "Add to study" for a move that isn't in the study. `key` identifies the attempted move, `index` the line.
  const [added, setAdded] = useState<{
    index: number;
    key: string;
    status: 'saving' | 'done' | 'error';
    text: string;
    login?: boolean;
  } | null>(null);

  const cur = currentLine(state);
  const moves = useMemo(() => cur?.line.moves ?? [], [cur]);
  const viewMove = state.viewPly > 0 ? moves[state.viewPly - 1] : undefined;
  const fen = viewMove?.fenAfter ?? cur?.chapter.startFen ?? '';
  const { dests, check } = useMemo(() => boardInfo(fen), [fen]);
  const userTurn = isUserTurn(state);
  const autoTurn = isAutoTurn(state);
  const lineDone = isLineComplete(state);
  const expected = expectedMove(state);
  const reviewing = state.viewPly < state.ply;
  const baseOrientation: Color = cur ? (cur.side === 'both' ? cur.chapter.orientation : cur.side) : 'white';
  const orientation = flipped ? opposite(baseOrientation) : baseOrientation;
  const fb = state.feedback;

  /** Sounds and stats for a move that advances the line, whether played by the user or the opponent. */
  const onAdvance = (m: LineMove) => {
    const completes = state.ply + 1 >= moves.length;
    if (settings.sound) {
      playSound(isCaptureSan(m.san) ? 'capture' : 'move');
      if (completes) setTimeout(() => playSound('success'), 150);
    }
    if (completes && cur) {
      const r = lineResult(state, cur.line.id);
      void recordLineResult(study.id, cur.line.id, {
        failed: r.mistakes + r.hints > 0,
        mistakes: r.mistakes,
        missed: r.missed,
      });
    }
  };

  const playOpponentMove = useEffectEvent(() => {
    if (expected) onAdvance(expected);
    dispatch({ type: 'autoMove' });
  });

  // Opponent replies automatically.
  useEffect(() => {
    if (!autoTurn) return;
    const delay = state.ply === 0 ? Math.max(600, settings.opponentDelayMs) : settings.opponentDelayMs;
    const t = setTimeout(() => playOpponentMove(), delay);
    return () => clearTimeout(t);
  }, [autoTurn, state.ply, state.index, state.seq, settings.opponentDelayMs]);

  // Fade the highlight on a wrongly attempted square.
  useEffect(() => {
    if (fb?.kind !== 'wrong' && fb?.kind !== 'alternative') return;
    const t = setTimeout(() => setFadedSeq(fb.seq), 900);
    return () => clearTimeout(t);
  }, [fb]);

  // Auto-advance to the next line after a completed line (paused while reviewing).
  const completeSeq = fb?.kind === 'complete' ? fb.seq : null;
  useEffect(() => {
    if (completeSeq === null || !settings.autoAdvance || reviewing) return;
    const t = setTimeout(() => dispatch({ type: 'goto', index: state.index + 1 }), 1300);
    return () => clearTimeout(t);
  }, [completeSeq, settings.autoAdvance, reviewing, state.index]);

  // Keyboard shortcuts.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target;
      if (t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement) return;
      if (e.metaKey || e.ctrlKey || e.altKey || document.querySelector('dialog[open]')) return;
      const k = e.key;
      if (k === 'ArrowLeft') dispatch({ type: 'view', ply: state.viewPly - 1 });
      else if (k === 'ArrowRight') dispatch({ type: 'view', ply: state.viewPly + 1 });
      else if (k === 'ArrowUp' || k === 'Home') dispatch({ type: 'view', ply: 0 });
      else if (k === 'ArrowDown' || k === 'End') dispatch({ type: 'view', ply: state.ply });
      else if (k === 'h') dispatch({ type: 'hint' });
      else if (k === 'f') setFlipped((f) => !f);
      else if (k === 'r') dispatch({ type: 'restartLine' });
      else if (k === 'n') dispatch({ type: 'goto', index: state.index + 1 });
      else if (k === 'p') dispatch({ type: 'goto', index: state.index - 1 });
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [state.viewPly, state.ply, state.index]);

  const summary = useMemo(() => summarize(state), [state]);

  if (!cur) {
    return (
      <div className="empty-state">
        <p>No lines to train with these settings.</p>
        <button className="btn btn-primary" onClick={onExit}>
          Back to chapters
        </button>
      </div>
    );
  }

  const onMove = (from: string, to: string) => {
    if (!expected) return;
    const uci = dragToUci(fen, from, to, expected.uci);
    if (!uci) return;
    const verdict = judgeMove(expected, uci);
    if (verdict === 'correct') onAdvance(expected);
    else if (settings.sound) playSound(verdict === 'wrong' ? 'error' : 'alternative');
    dispatch({ type: 'userMove', uci, revealAfter: settings.revealAfter });
  };

  const shapes: DrawShape[] = [];
  if (settings.showStudyShapes) {
    const src = viewMove ? viewMove.shapes : cur.chapter.introShapes;
    shapes.push(...(src as DrawShape[]));
  }
  if (userTurn && expected && state.hint > 0) {
    shapes.push(
      state.hint === 1
        ? { orig: expected.from, brush: 'paleGreen' }
        : { orig: expected.from, dest: hintDest(expected) as DrawShape['dest'], brush: 'green' },
    );
  }

  const highlights = new Map<string, string>();
  if ((fb?.kind === 'wrong' || fb?.kind === 'alternative') && fb.seq !== fadedSeq && !reviewing) {
    highlights.set(fb.uci.slice(2, 4), fb.kind === 'wrong' ? 'bad' : 'alt');
  }

  const result = lineResult(state, cur.line.id);
  const total = state.queue.length;
  const turnName = turnOf(fen) === 'white' ? 'White' : 'Black';

  let status: { tone: string; text: string; caption?: string };
  if (state.finished) status = { tone: 'done', text: 'Session complete!' };
  else if (reviewing)
    status = { tone: 'info', caption: 'Reviewing', text: viewMove ? formatMoveLabel(viewMove, true) : 'Start position' };
  else if (lineDone)
    status =
      result.mistakes + result.hints === 0
        ? { tone: 'good', text: 'Line complete — perfect!' }
        : {
            tone: 'warn',
            text: `Line complete · ${result.mistakes} mistake${result.mistakes === 1 ? '' : 's'}${result.hints ? `, ${result.hints} hint${result.hints === 1 ? '' : 's'}` : ''}`,
          };
  else if (autoTurn) status = { tone: 'info', text: 'Opponent is moving…' };
  else if (fb?.kind === 'wrong') status = { tone: 'bad', text: state.hint === 2 ? 'Play the arrow move' : 'Not this one, try again' };
  else if (fb?.kind === 'alternative')
    status = { tone: 'alt', text: `${fb.san} is also in the study, but this line goes another way. Try again.` };
  else status = { tone: 'turn', text: `Your move · ${turnName}` };

  const comment = viewMove ? viewMove.comment : cur.chapter.intro;
  const nags = viewMove ? nagSymbols(viewMove.nags) : '';

  // A move the study doesn't have can be saved to the Lichess study as a new branch at this point.
  const wrongKey = fb?.kind === 'wrong' && !reviewing ? `${state.index}:${state.ply}:${fb.uci}` : null;
  const canAdd = !!wrongKey && !!expected && isEditable(study, cur.chapter) && added?.key !== wrongKey;
  const addWrongMove = async () => {
    if (fb?.kind !== 'wrong' || !wrongKey || !expected) return;
    const san = uciToSan(fen, fb.uci) ?? fb.uci;
    const label = formatMoveLabel({ san, color: expected.color, moveNumber: expected.moveNumber }, true);
    const base = { index: state.index, key: wrongKey };
    if (!canEditStudies()) {
      setAdded({
        ...base,
        status: 'error',
        text: `Adding ${label} needs ${getToken() ? 'permission to edit your studies' : 'a Lichess login'}.`,
        login: true,
      });
      return;
    }
    setAdded({ ...base, status: 'saving', text: `Adding ${label} to the study…` });
    try {
      const path = [...moves.slice(0, state.ply).map((m) => m.uci), fb.uci];
      const r = await addLineToStudy(study.id, cur.chapter.id, path);
      // Only report success once the study downloaded again from Lichess has the move.
      const onLichess = !!r.study && lineStartingWith(viewEntries(r.study.chapters), cur.chapter.id, path) >= 0;
      if (!r.changed) setAdded({ ...base, status: 'done', text: `${label} is already in the study.` });
      else if (onLichess) {
        const text = `Saved ${label} to Lichess. It counts as a study move from your next session on.`;
        setAdded({ ...base, status: 'done', text });
        setToast({ id: Date.now(), text: `Saved ${label} to Lichess.`, href: cur.chapter.url });
      } else {
        setAdded({
          ...base,
          status: 'error',
          text: `Lichess accepted ${label}, but it isn't in the study when downloaded again. Check the chapter on Lichess.`,
        });
      }
    } catch (e) {
      setAdded({
        ...base,
        status: 'error',
        text:
          e instanceof StudyWriteError || !isNetworkError(e)
            ? e instanceof Error
              ? e.message
              : String(e)
            : "Couldn't reach Lichess. Check your connection and try again.",
        login: e instanceof StudyWriteError && e.needsLogin,
      });
    }
  };

  return (
    <div className="trainer">
      <div className="trainer-board">
        <div className={`board-wrap board-theme-${settings.boardTheme}`}>
          <Board
            fen={fen}
            orientation={orientation}
            turnColor={turnOf(fen)}
            movableColor={userTurn ? turnOf(fen) : undefined}
            dests={dests}
            lastMove={viewMove ? [viewMove.from, viewMove.to] : undefined}
            check={check}
            shapes={shapes}
            highlights={highlights}
            showDests={settings.showDests}
            animationMs={settings.animationMs}
            onMove={onMove}
          />
        </div>
        <div className="progress" aria-label={`Line ${state.index + 1} of ${total}`}>
          <div className="progress-fill" style={{ width: `${((state.index + (lineDone ? 1 : 0)) / total) * 100}%` }} />
        </div>
      </div>

      <aside className="trainer-panel">
        <div className="line-header">
          <div>
            <div className="line-chapter">{cur.chapter.name}</div>
            <div className="muted small">
              Line {state.index + 1} of {total} · You play{' '}
              {cur.side === 'both' ? 'both sides' : cur.side === 'white' ? 'White' : 'Black'}
            </div>
          </div>
          <div className="score-chips">
            <span className="chip chip-good" title="Perfect lines">
              <Icon name="check" size={14} /> {summary.perfect}
            </span>
            <span className="chip chip-bad" title="Lines with mistakes or hints">
              <Icon name="close" size={14} /> {summary.failed.length}
            </span>
          </div>
        </div>

        <div key={fb?.kind === 'wrong' ? fb.seq : 'status'} className={`status status-${status.tone}`} role="status">
          <div className="status-text">
            {status.caption && <span className="status-caption">{status.caption}</span>}
            <span className={status.caption ? 'status-main' : undefined}>{status.text}</span>
          </div>
          <div className="status-actions">
            {canAdd && (
              <button
                className="btn btn-small btn-secondary"
                onClick={() => void addWrongMove()}
                title="Save this move to the Lichess study as a new branch"
              >
                <span>
                  Add<span className="status-btn-extra"> to study</span>
                </span>
              </button>
            )}
            {reviewing && !state.finished && (
              <>
                <button
                  className="btn btn-small btn-secondary"
                  aria-label="Practice from here"
                  onClick={() => dispatch({ type: 'practiceFromView' })}
                >
                  <span>
                    Practice<span className="status-btn-extra"> from here</span>
                  </span>
                </button>
                <button className="btn btn-small btn-primary" onClick={() => dispatch({ type: 'view', ply: state.ply })}>
                  Resume
                </button>
              </>
            )}
            {!reviewing && lineDone && !state.finished && (
              <button className="btn btn-small btn-primary" onClick={() => dispatch({ type: 'goto', index: state.index + 1 })}>
                {state.index + 1 < total ? 'Next line' : 'Finish'} <Icon name="next" size={16} />
              </button>
            )}
            {state.finished && (
              <button className="btn btn-small btn-primary" onClick={() => setResultsClosed(false)}>
                Results
              </button>
            )}
          </div>
        </div>

        {added && added.index === state.index && (
          <p
            className={`small add-note notice ${added.status === 'error' ? 'error' : added.status === 'done' ? 'good' : 'muted'}`}
            role="status"
          >
            {added.status === 'done' && <Icon name="check" size={14} />}
            <span>
              {added.text}
              {added.login && (
                <>
                  {' '}
                  <button className="link-btn" onClick={() => void startLogin()}>
                    Log in to save
                  </button>{' '}
                  (this ends the session; Lichess asks once).
                </>
              )}
            </span>
          </p>
        )}

        <div className="controls">
          <button className="icon-btn" title="Previous line (p)" onClick={() => dispatch({ type: 'goto', index: state.index - 1 })} disabled={state.index === 0}>
            <Icon name="skipPrev" />
          </button>
          <button className="icon-btn" title="Start of line (↑)" onClick={() => dispatch({ type: 'view', ply: 0 })} disabled={state.viewPly === 0}>
            <Icon name="first" />
          </button>
          <button className="icon-btn" title="Back (←)" onClick={() => dispatch({ type: 'view', ply: state.viewPly - 1 })} disabled={state.viewPly === 0}>
            <Icon name="prev" />
          </button>
          <button className="icon-btn" title="Forward (→)" onClick={() => dispatch({ type: 'view', ply: state.viewPly + 1 })} disabled={!reviewing}>
            <Icon name="next" />
          </button>
          <button className="icon-btn" title="Current position (↓)" onClick={() => dispatch({ type: 'view', ply: state.ply })} disabled={!reviewing}>
            <Icon name="last" />
          </button>
          <button className="icon-btn" title="Hint (h)" onClick={() => dispatch({ type: 'hint' })} disabled={!userTurn || state.hint === 2}>
            <Icon name="hint" />
          </button>
          <button className="icon-btn" title="Restart line (r)" onClick={() => dispatch({ type: 'restartLine' })}>
            <Icon name="restart" />
          </button>
          <button className="icon-btn" title="Flip board (f)" onClick={() => setFlipped((f) => !f)}>
            <Icon name="flip" />
          </button>
          <button className="icon-btn" title="Skip to next line (n)" onClick={() => dispatch({ type: 'goto', index: state.index + 1 })}>
            <Icon name="skipNext" />
          </button>
        </div>

        <MoveList
          moves={moves}
          shown={state.ply}
          current={state.viewPly}
          side={cur.side}
          onSelect={(ply) => dispatch({ type: 'view', ply })}
        />

        {settings.showComments && (comment || (!viewMove && cur.chapter.opening)) && (
          <section className="comment card">
            {viewMove ? (
              <h3>
                {formatMoveLabel(viewMove, true)}
                {nags}
              </h3>
            ) : (
              cur.chapter.opening && <h3>{cur.chapter.opening}</h3>
            )}
            {comment && <p>{comment}</p>}
          </section>
        )}

        {viewMove && (
          <ExplainPanel
            key={`${cur.line.id}-${state.viewPly}`}
            studyName={study.name}
            chapterName={cur.chapter.name}
            opening={cur.chapter.opening}
            moves={moves}
            index={state.viewPly - 1}
            userPlaysThisMove={isUserMove(cur.side, viewMove)}
            onOpenSettings={onOpenSettings}
          />
        )}

        <div className="links">
          <a href={analysisUrl(fen, orientation)} target="_blank" rel="noreferrer">
            <Icon name="analysis" size={16} /> Analyze on Lichess
          </a>
          {cur.chapter.url && (
            <a href={cur.chapter.url} target="_blank" rel="noreferrer">
              <Icon name="external" size={16} /> Open chapter
            </a>
          )}
        </div>
      </aside>

      <Toast toast={toast} onClose={() => setToast(null)} />

      <ResultsDialog
        open={state.finished && !resultsClosed}
        summary={summary}
        onClose={() => setResultsClosed(true)}
        onExit={onExit}
        onRestart={() => {
          setResultsClosed(false);
          dispatch({ type: 'reset', queue: orderLines(state.queue, settings.order === 'study' ? 'study' : 'random') });
        }}
        onRetryFailed={() => {
          setResultsClosed(false);
          dispatch({ type: 'reset', queue: summary.failed });
        }}
      />
    </div>
  );
}
