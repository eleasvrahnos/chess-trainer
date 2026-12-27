import { LichessError, fetchStudyPgn, isNetworkError } from './lichess';
import { type CachedStudy, loadCachedStudy, saveCachedStudy } from './storage';
import { type Study, parseStudy } from './study';

export function parseCachedStudy(c: CachedStudy): Study {
  return parseStudy(c.pgn, { id: c.id, source: c.source, name: c.source === 'file' ? c.name : undefined });
}

/** The study saved on this device, or downloaded from Lichess if it isn't saved yet. */
export async function getStudy(id: string): Promise<Study> {
  const cached = await loadCachedStudy(id);
  if (cached) return parseCachedStudy(cached);
  if (id.startsWith('file-')) throw new Error('This imported file is no longer stored on this device. Import it again.');
  return downloadStudy(id);
}

/** Fetches a Lichess study and saves it on this device. */
export async function downloadStudy(id: string, opts: { addToRecent?: boolean } = {}): Promise<Study> {
  const pgn = await fetchStudyPgn(id);
  const study = parseStudy(pgn, { id, source: 'lichess' });
  await saveCachedStudy({ id, name: study.name, source: 'lichess', pgn, fetchedAt: Date.now() }, opts);
  return study;
}

export interface DownloadResult {
  saved: number;
  failed: number;
  stoppedEarly?: string;
}

/** Saves several studies one after another, reporting progress. Stops if offline or rate limited. */
export async function downloadStudies(
  ids: string[],
  onProgress: (done: number) => void,
): Promise<DownloadResult> {
  let saved = 0;
  let failed = 0;
  for (let i = 0; i < ids.length; i++) {
    try {
      await downloadStudy(ids[i], { addToRecent: false });
      saved++;
    } catch (e) {
      if (isNetworkError(e)) return { saved, failed, stoppedEarly: 'Lost the connection.' };
      if (e instanceof LichessError && e.status === 429) {
        return { saved, failed, stoppedEarly: 'Lichess asked to slow down. Wait a minute and try again.' };
      }
      failed++;
    }
    onProgress(i + 1);
  }
  return { saved, failed };
}
