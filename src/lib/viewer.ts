import { normalizeMove } from 'chessops/chess';
import { makeFen } from 'chessops/fen';
import { makeSanAndPlay } from 'chessops/san';
import { makeSquare, makeUci, parseUci } from 'chessops/util';
import { positionFromFen } from './chess';
import type { Chapter, Line, LineMove } from './study';

export interface ViewEntry {
  chapter: Chapter;
  line: Line;
}

/** Every line of every chapter, in study order. */
export function viewEntries(chapters: Chapter[]): ViewEntry[] {
  return chapters.flatMap((chapter) => chapter.lines.map((line) => ({ chapter, line })));
}

/** How many moves two lines share from the start. */
export function sharedPlies(a: LineMove[], b: LineMove[]): number {
  let i = 0;
  while (i < a.length && i < b.length && a[i].uci === b[i].uci) i++;
  return i;
}

/** Lines of the same chapter that play the same first `ply` moves as `from`. */
function followsUntil(e: ViewEntry, from: ViewEntry, ply: number): boolean {
  return e.chapter.id === from.chapter.id && e.line.moves.length > ply && sharedPlies(e.line.moves, from.line.moves) >= ply;
}

/**
 * The line to show after playing `uci` at `ply` of the current line: the current line if it goes that way,
 * otherwise the first line of the chapter that does. -1 if the study doesn't have that move here.
 */
export function branchTarget(entries: ViewEntry[], index: number, ply: number, uci: string): number {
  const cur = entries[index];
  if (cur.line.moves[ply]?.uci === uci) return index;
  return entries.findIndex((e) => followsUntil(e, cur, ply) && e.line.moves[ply].uci === uci);
}

/** How many lines continue with each study move at `ply` of the current line. */
export function linesPerMove(entries: ViewEntry[], index: number, ply: number): Map<string, number> {
  const cur = entries[index];
  const counts = new Map<string, number>();
  for (const e of entries) {
    if (!followsUntil(e, cur, ply)) continue;
    const uci = e.line.moves[ply].uci;
    counts.set(uci, (counts.get(uci) ?? 0) + 1);
  }
  return counts;
}

/** Where to land when moving to another line: on its first move that differs, or the start of a new chapter. */
export function landingPly(from: ViewEntry, to: ViewEntry): number {
  if (from.chapter.id !== to.chapter.id) return 0;
  return Math.min(sharedPlies(from.line.moves, to.line.moves) + 1, to.line.moves.length);
}

/** The first line of a chapter that starts with `path` (UCI moves), or -1. */
export function lineStartingWith(entries: ViewEntry[], chapterId: string, path: string[]): number {
  return entries.findIndex(
    (e) => e.chapter.id === chapterId && e.line.moves.length >= path.length && path.every((uci, i) => e.line.moves[i].uci === uci),
  );
}

/** A move played on the board that isn't in the study yet, shaped like a study move so the move list can show it. */
export function draftMove(fenBefore: string, uci: string): LineMove | null {
  const pos = positionFromFen(fenBefore);
  const parsed = parseUci(uci);
  if (!pos || !parsed) return null;
  const move = normalizeMove(pos, parsed);
  if (!pos.isLegal(move) || !('from' in move)) return null;
  const color = pos.turn;
  const moveNumber = pos.fullmoves;
  const san = makeSanAndPlay(pos, move);
  return {
    san,
    uci: makeUci(move),
    from: makeSquare(move.from),
    to: makeSquare(move.to),
    fenBefore,
    fenAfter: makeFen(pos.toSetup()),
    color,
    moveNumber,
    comment: '',
    shapes: [],
    nags: [],
    options: [],
  };
}
