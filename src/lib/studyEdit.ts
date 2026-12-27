import { normalizeMove } from 'chessops/chess';
import {
  ChildNode,
  type Game,
  type Node,
  type PgnNodeData,
  isChildNode,
  makeComment,
  makePgn,
  parseComment,
  parsePgn,
  startingPosition,
} from 'chessops/pgn';
import { makeSan, parseSan } from 'chessops/san';
import { makeUci, parseUci } from 'chessops/util';
import { StudyWriteError, canEditStudies, fetchChapterPgn, updateChapterMoves } from './lichess';
import { downloadStudy } from './offline';
import { type Chapter, type Study, cleanComments } from './study';

export interface PgnEdit {
  pgn: string;
  changed: boolean;
}

/** Only Lichess studies can be edited, and only chapters whose Lichess id is known. */
export function isEditable(study: Study, chapter: Chapter): boolean {
  return study.source === 'lichess' && /^[A-Za-z0-9]{8}$/.test(chapter.id);
}

function chapterGame(pgn: string): Game<PgnNodeData> {
  const game = parsePgn(pgn)[0];
  if (!game) throw new Error("Couldn't read the chapter from Lichess.");
  return game;
}

/** One blank line wherever a comment has line breaks. */
const paragraphs = (comment: string) => comment.replace(/[^\S\n]*\n\s*/g, '\n\n');

/**
 * Lichess' PGN export turns blank lines in move comments into single line breaks (blank lines separate games in
 * PGN), but its import accepts them. Restoring them before saving keeps each save from squashing the paragraphs of
 * every comment in the chapter. Intro and variation-start comments are exported as they are, so they're left alone.
 */
function makeChapterPgn(game: Game<PgnNodeData>): string {
  const restore = (node: Node<PgnNodeData>) => {
    for (const child of node.children) {
      if (child.data.comments) child.data.comments = child.data.comments.map(paragraphs);
      restore(child);
    }
  };
  restore(game.moves);
  return makePgn(game);
}

/** Follows `path` (UCI moves from the chapter start) through the move tree, adding missing moves when `add` is set. */
function follow(game: Game<PgnNodeData>, path: string[], add: boolean): { node: Node<PgnNodeData>; added: number } {
  const start = startingPosition(game.headers);
  if (start.isErr) throw new Error("This chapter's starting position can't be read.");
  const pos = start.value;
  let node: Node<PgnNodeData> = game.moves;
  let added = 0;
  for (const uci of path) {
    const parsed = parseUci(uci);
    const move = parsed && normalizeMove(pos, parsed);
    if (!move || !pos.isLegal(move)) throw new Error(`${uci} isn't a legal move here.`);
    const wanted = makeUci(move);
    let child = node.children.find((c) => {
      const m = parseSan(pos, c.data.san);
      return !!m && makeUci(m) === wanted;
    });
    if (!child) {
      if (!add) throw new Error('That position is no longer in the chapter. It may have been changed on Lichess.');
      // Appended after the existing moves, so it becomes a variation and the main line stays as it is.
      child = new ChildNode<PgnNodeData>({ san: makeSan(pos, move) });
      node.children.push(child);
      added++;
    }
    pos.play(move);
    node = child;
  }
  return { node, added };
}

/** Adds the moves of `path` that the chapter doesn't have yet, as a new variation. */
export function addLineToPgn(pgn: string, path: string[]): PgnEdit {
  const game = chapterGame(pgn);
  const { added } = follow(game, path, true);
  return { pgn: makeChapterPgn(game), changed: added > 0 };
}

/** Replaces the text of comments, keeping their arrows, circles, clock, evaluation and other [%…] commands. */
export function withCommentText(comments: string[], text: string): string[] {
  const parsed = comments.map(parseComment);
  const commands = parsed.flatMap((c) => c.text.match(/\[%[^\]]*\]/g) ?? []);
  const comment = makeComment({
    text: [text.trim(), ...commands].filter(Boolean).join(' '),
    shapes: parsed.flatMap((c) => c.shapes),
    clock: parsed.find((c) => c.clock !== undefined)?.clock,
    emt: parsed.find((c) => c.emt !== undefined)?.emt,
    evaluation: parsed.find((c) => c.evaluation)?.evaluation,
  }).trim();
  return comment ? [comment] : [];
}

/** Sets the comment after the move reached by `path`, or the chapter's intro comment for an empty path. */
export function setCommentInPgn(pgn: string, path: string[], text: string): PgnEdit {
  const game = chapterGame(pgn);
  const { node } = follow(game, path, false);
  let before: string[];
  let after: string[];
  if (isChildNode(node)) {
    before = [...(node.data.startingComments ?? []), ...(node.data.comments ?? [])];
    after = withCommentText(before, text);
    node.data.startingComments = undefined;
    node.data.comments = after;
  } else {
    before = game.comments ?? [];
    after = withCommentText(before, text);
    game.comments = after;
  }
  // Arrows, clocks and the like are kept as they are, so only the visible text can change.
  return { pgn: makeChapterPgn(game), changed: cleanComments(before).text !== cleanComments(after).text };
}

export interface StudyEditResult {
  changed: boolean;
  /** The study as Lichess now has it, or null if saving worked but downloading the update didn't. */
  study: Study | null;
}

/** Loads the chapter as it is on Lichess right now, changes it, writes it back and refreshes the saved copy. */
async function editChapter(studyId: string, chapterId: string, change: (pgn: string) => PgnEdit): Promise<StudyEditResult> {
  if (!canEditStudies()) {
    throw new StudyWriteError('Saving to Lichess needs permission to edit your studies. Log in again to allow it.', true);
  }
  const edit = change(await fetchChapterPgn(studyId, chapterId));
  if (edit.changed) await updateChapterMoves(studyId, chapterId, edit.pgn);
  const study = await downloadStudy(studyId, { addToRecent: false }).catch(() => null);
  return { changed: edit.changed, study };
}

export function addLineToStudy(studyId: string, chapterId: string, path: string[]): Promise<StudyEditResult> {
  return editChapter(studyId, chapterId, (pgn) => addLineToPgn(pgn, path));
}

export function setCommentInStudy(studyId: string, chapterId: string, path: string[], text: string): Promise<StudyEditResult> {
  return editChapter(studyId, chapterId, (pgn) => setCommentInPgn(pgn, path, text));
}
