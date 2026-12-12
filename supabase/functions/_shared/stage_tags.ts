// F43 (0059) S6 Stage from tags: queue the Stage changes the Leads Notes tags call for
// (stage_tags_queue, any project), then write them to Notion (live project only: staging shares
// the token). Same safety as F38's Pay status: the write goes ahead only if the mirror AND the
// Notion page still show the Stage Slate read; 3 tries; errors on Autopilot. Off by default
// (autopilot_switches 'stage_from_tags'). Never touches anything but the Stage number.
import { admin } from './db.ts';
import { DS, getDataSource, getPage, updatePage } from './notion.ts';
import type { Schema } from './sales_desk.ts';
import { stageProps, stageShows } from './stage_tags_text.ts';

type StageWrite = { id: string; lead_id: string; business: string | null; from_stage: number | null; to_stage: number; tag: string };

/** One run. null when the job is switched off. */
export async function stageFromTags(live: boolean): Promise<string | null> {
  const db = admin();
  const { data: n, error } = await db.rpc('stage_tags_queue');
  if (error) { if (error.code === 'PGRST202') return null; throw error; } // 0059 not applied yet: stay quiet
  if (n === null) return null;
  const r = `${n} queued, ${live ? await writeStages() : 'staging: not written'}`;
  await db.rpc('ap2_ran', { k: 'stage_from_tags', result: r });
  return r;
}

async function writeStages(): Promise<string> {
  const db = admin();
  const { data, error } = await db.rpc('stage_writes_to_write');
  if (error) throw error;
  const rows = (data ?? []) as StageWrite[];
  if (!rows.length) return '0 written';
  const schema = (await getDataSource(DS.leads)).properties as Schema;
  let ok = 0, skipped = 0;
  for (const w of rows) {
    try {
      const page = await getPage(w.lead_id);
      if (!stageShows(page, w.from_stage)) {
        await db.rpc('stage_write_done', { id: w.id, skipped: 'Changed in Notion' });
        skipped++;
        continue;
      }
      const props = stageProps(schema, w.to_stage);
      if (!Object.keys(props).length) throw new Error('Leads has no number property called Stage');
      await updatePage(w.lead_id, props);
      await db.rpc('stage_write_done', { id: w.id });
      ok++;
    } catch (e) {
      await db.rpc('stage_write_done', { id: w.id, error: (e as Error).message });
    }
  }
  return `${ok} of ${rows.length} written${skipped ? `, ${skipped} changed in Notion` : ''}`;
}
