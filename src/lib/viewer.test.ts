import { describe, expect, it } from 'vitest';
import { parseStudy } from './study';
import { branchTarget, landingPly, linesPerMove, viewEntries } from './viewer';

const PGN = `[Event "Rep: Italian"]
[ChapterName "Italian"]

1. e4 e5 2. Nf3 Nc6 (2... d6 3. d4) (2... Nf6 3. Nxe5) 3. Bc4 *

[Event "Rep: QG"]
[ChapterName "QG"]

1. d4 d5 *
`;

const entries = viewEntries(parseStudy(PGN, { id: 's', source: 'file' }).chapters);

describe('line viewer navigation', () => {
  it('switches to the line that plays a study move at the current position', () => {
    // After 1. e4 e5 2. Nf3 (ply 3) the study has Nc6, d6 and Nf6.
    expect(branchTarget(entries, 0, 3, 'b8c6')).toBe(0);
    expect(entries[branchTarget(entries, 0, 3, 'd7d6')].line.moves.map((m) => m.san)).toEqual(['e4', 'e5', 'Nf3', 'd6', 'd4']);
    expect(branchTarget(entries, 0, 3, 'a7a6')).toBe(-1);
    // Lines from another chapter never count, even with the same moves so far.
    expect(branchTarget(entries, 0, 0, 'd2d4')).toBe(-1);
  });

  it('counts the lines behind each study move', () => {
    expect(Object.fromEntries(linesPerMove(entries, 0, 0))).toEqual({ e2e4: 3 });
    expect(Object.fromEntries(linesPerMove(entries, 1, 3))).toEqual({ b8c6: 1, d7d6: 1, g8f6: 1 });
  });

  it('lands on the first new move of the next line, or the start of a new chapter', () => {
    expect(landingPly(entries[0], entries[1])).toBe(4);
    expect(landingPly(entries[2], entries[3])).toBe(0);
  });
});
