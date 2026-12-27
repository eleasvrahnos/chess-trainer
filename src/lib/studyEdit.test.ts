import { type ChildNode, type PgnNodeData, parsePgn } from 'chessops/pgn';
import { describe, expect, it } from 'vitest';
import { addLineToPgn, setCommentInPgn } from './studyEdit';

const PGN = `[Event "Rep: Italian"]
[ChapterURL "https://lichess.org/study/abcdefgh/ijklmnop"]
[Orientation "white"]

{ Develop fast. } 1. e4 { [%clk 0:05:00] Best by test. } 1... e5 2. Nf3 Nc6 (2... d6 3. d4) 3. Bc4 { [%cal Gc4f7] Eyeing f7. } 3... Bc5 4. O-O *
`;

const game = (pgn: string) => parsePgn(pgn)[0];
const mainline = (pgn: string) => [...game(pgn).moves.mainline()].map((d) => d.san);
/** The node reached by following SAN moves from the start. */
function nodeAt(pgn: string, sans: string[]): ChildNode<PgnNodeData> {
  let node = game(pgn).moves;
  for (const san of sans) node = node.children.find((c) => c.data.san === san)!;
  return node as ChildNode<PgnNodeData>;
}

describe('addLineToPgn', () => {
  it('adds new moves as a variation and leaves the rest of the chapter alone', () => {
    const { pgn, changed } = addLineToPgn(PGN, ['e2e4', 'e7e5', 'g1f3', 'g8f6', 'f3e5']);
    expect(changed).toBe(true);
    expect(mainline(pgn)).toEqual(mainline(PGN));
    expect(nodeAt(pgn, ['e4', 'e5', 'Nf3']).children.map((c) => c.data.san)).toEqual(['Nc6', 'd6', 'Nf6']);
    expect(nodeAt(pgn, ['e4', 'e5', 'Nf3', 'Nf6']).children.map((c) => c.data.san)).toEqual(['Nxe5']);
    expect(pgn).toContain('[%clk 0:05:00]');
    expect(pgn).toContain('[%cal Gc4f7]');
  });

  it('changes nothing for moves already there, whichever way castling is written', () => {
    const path = ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1c4', 'f8c5'];
    expect(addLineToPgn(PGN, [...path, 'e1g1']).changed).toBe(false);
    expect(addLineToPgn(PGN, [...path, 'e1h1']).changed).toBe(false);
  });
});

describe('setCommentInPgn', () => {
  it("replaces a move's text but keeps its arrows and clock", () => {
    const bc4 = setCommentInPgn(PGN, ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1c4'], 'Aims at f7.');
    expect(bc4.changed).toBe(true);
    const comment = nodeAt(bc4.pgn, ['e4', 'e5', 'Nf3', 'Nc6', 'Bc4']).data.comments!.join(' ');
    expect(comment).toContain('Aims at f7.');
    expect(comment).toContain('[%cal Gc4f7]');
    expect(comment).not.toContain('Eyeing');

    const cleared = setCommentInPgn(PGN, ['e2e4'], '');
    expect(nodeAt(cleared.pgn, ['e4']).data.comments).toEqual(['[%clk 0:05:00]']);
  });

  it('edits the chapter intro for the start position, and refuses positions the chapter lacks', () => {
    expect(game(setCommentInPgn(PGN, [], 'Fast development.').pgn).comments).toEqual(['Fast development.']);
    expect(setCommentInPgn(PGN, [], 'Develop fast.').changed).toBe(false);
    expect(() => setCommentInPgn(PGN, ['d2d4'], 'x')).toThrow(/no longer in the chapter/);
  });
});

describe('paragraphs in comments', () => {
  // Lichess' export writes a comment's blank lines as single line breaks.
  const exported = PGN.replace('Eyeing f7.', 'Eyeing f7.\nThe weakest square.');
  const bc4 = ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1c4'];

  it('puts the blank lines back when saving, so Lichess keeps showing paragraphs', () => {
    const { pgn } = addLineToPgn(exported, ['d2d4']);
    expect(nodeAt(pgn, ['e4', 'e5', 'Nf3', 'Nc6', 'Bc4']).data.comments!.join(' ')).toContain(
      'Eyeing f7.\n\nThe weakest square.',
    );
  });

  it('treats a comment saved as the app shows it as unchanged', () => {
    expect(setCommentInPgn(exported, bc4, 'Eyeing f7.\n\nThe weakest square.').changed).toBe(false);
    expect(setCommentInPgn(exported, bc4, 'Eyeing f7.').changed).toBe(true);
  });
});
