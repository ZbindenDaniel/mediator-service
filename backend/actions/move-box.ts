import type { IncomingMessage, ServerResponse } from 'http';
import { resolveActor } from '../utils/actor';
import fs from 'fs';
import path from 'path';
import { defineHttpAction } from './index';
import { resolveStandortLabel } from '../standort-label';
import { MEDIA_UPLOAD_STAGING_DIR, resolveUploadMediaPath } from '../lib/media';
import { emitMediaAudit } from '../lib/media-audit';
import { assertPathWithinRoot, resolvePathWithinRoot } from '../lib/path-guard';
import { withTransaction } from '../db-client';
import { guardWrite } from '../utils/write-guard';
import { isUnkatalogisiertBoxId } from '../../models/box';

const BOX_MEDIA_PREFIX = '/media/';
const BOX_MEDIA_FOLDER = 'boxes';
// TODO(agent): Confirm label preservation remains intact for note-only updates after label input removal.
// TODO(move-box-response): Reconfirm photoPath response payload contract with tests and frontend.

function sanitizeBoxMediaSegment(segment: string): string {
  return segment.replace(/[^a-zA-Z0-9_-]/g, '_');
}

function resolveBoxMediaDirectory(boxId: string): { absoluteDir: string; relativeDir: string } {
  const safeId = sanitizeBoxMediaSegment(boxId);
  const relativeDir = path.posix.join(BOX_MEDIA_FOLDER, safeId);
  const absoluteDir = assertPathWithinRoot(
    MEDIA_UPLOAD_STAGING_DIR,
    path.resolve(resolveUploadMediaPath(relativeDir)),
    { logger: console, operation: 'move-box:resolve-media-directory' }
  );
  return { absoluteDir, relativeDir };
}

function removeExistingBoxMedia(boxId: string): void {
  try {
    const { absoluteDir } = resolveBoxMediaDirectory(boxId);
    if (!fs.existsSync(absoluteDir)) {
      return;
    }
    const stat = fs.statSync(absoluteDir);
    if (!stat.isDirectory()) {
      emitMediaAudit({
        action: 'delete',
        scope: 'box',
        identifier: { artikelNummer: null, itemUUID: null },
        path: absoluteDir,
        root: MEDIA_UPLOAD_STAGING_DIR,
        outcome: 'blocked',
        reason: 'expected-directory',
      });
      console.warn('Expected box media directory but found different file type', { boxId, absoluteDir });
      return;
    }
    const entries = fs.readdirSync(absoluteDir);
    for (const entry of entries) {
      const absoluteEntry = resolvePathWithinRoot(MEDIA_UPLOAD_STAGING_DIR, path.join(absoluteDir, entry), {
        logger: console,
        operation: 'move-box:remove-existing-entry'
      });
      if (!absoluteEntry) {
        console.warn('[move-box] Rejecting delete attempt outside staging root', {
          boxId,
          entry,
          stagingRoot: MEDIA_UPLOAD_STAGING_DIR
        });
        emitMediaAudit({
          action: 'delete',
          scope: 'box',
          identifier: { artikelNummer: null, itemUUID: null },
          path: path.join(absoluteDir, entry),
          root: MEDIA_UPLOAD_STAGING_DIR,
          outcome: 'blocked',
          reason: 'outside-staging-root',
        });
        continue;
      }
      emitMediaAudit({
        action: 'delete',
        scope: 'box',
        identifier: { artikelNummer: null, itemUUID: null },
        path: absoluteEntry,
        root: MEDIA_UPLOAD_STAGING_DIR,
        outcome: 'start',
        reason: 'replace-photo',
      });
      try {
        fs.unlinkSync(absoluteEntry);
        emitMediaAudit({
          action: 'delete',
          scope: 'box',
          identifier: { artikelNummer: null, itemUUID: null },
          path: absoluteEntry,
          root: MEDIA_UPLOAD_STAGING_DIR,
          outcome: 'success',
          reason: 'replace-photo',
        });
      } catch (unlinkErr) {
        emitMediaAudit({
          action: 'delete',
          scope: 'box',
          identifier: { artikelNummer: null, itemUUID: null },
          path: absoluteEntry,
          root: MEDIA_UPLOAD_STAGING_DIR,
          outcome: 'error',
          reason: 'unlink-failed',
          error: unlinkErr,
        });
        console.error('Failed to remove existing box photo', { boxId, entry, unlinkErr });
      }
    }
    if (fs.readdirSync(absoluteDir).length === 0) {
      const safeAbsoluteDir = resolvePathWithinRoot(MEDIA_UPLOAD_STAGING_DIR, absoluteDir, {
        logger: console,
        operation: 'move-box:remove-empty-directory'
      });
      if (!safeAbsoluteDir) {
        console.warn('[move-box] Rejecting directory prune attempt outside staging root', {
          boxId,
          absoluteDir,
          stagingRoot: MEDIA_UPLOAD_STAGING_DIR
        });
        emitMediaAudit({
          action: 'prune',
          scope: 'box',
          identifier: { artikelNummer: null, itemUUID: null },
          path: absoluteDir,
          root: MEDIA_UPLOAD_STAGING_DIR,
          outcome: 'blocked',
          reason: 'outside-staging-root',
        });
        return;
      }
      emitMediaAudit({
        action: 'prune',
        scope: 'box',
        identifier: { artikelNummer: null, itemUUID: null },
        path: absoluteDir,
        root: MEDIA_UPLOAD_STAGING_DIR,
        outcome: 'start',
        reason: 'empty-directory',
      });
      try {
        fs.rmdirSync(safeAbsoluteDir);
        emitMediaAudit({
          action: 'prune',
          scope: 'box',
          identifier: { artikelNummer: null, itemUUID: null },
          path: safeAbsoluteDir,
          root: MEDIA_UPLOAD_STAGING_DIR,
          outcome: 'success',
          reason: 'empty-directory',
        });
      } catch (removeDirErr) {
        emitMediaAudit({
          action: 'prune',
          scope: 'box',
          identifier: { artikelNummer: null, itemUUID: null },
          path: safeAbsoluteDir,
          root: MEDIA_UPLOAD_STAGING_DIR,
          outcome: 'error',
          reason: 'rmdir-failed',
          error: removeDirErr,
        });
        console.warn('Failed to remove empty box media directory', { boxId, removeDirErr });
      }
    }
  } catch (err) {
    emitMediaAudit({
      action: 'delete',
      scope: 'box',
      identifier: { artikelNummer: null, itemUUID: null },
      path: null,
      root: MEDIA_UPLOAD_STAGING_DIR,
      outcome: 'error',
      reason: 'cleanup-failed',
      error: err,
    });
    console.error('Failed to clean up box media directory', { boxId, err });
  }
}

function persistBoxPhoto(boxId: string, dataUrl: string): string | null {
  const match = dataUrl.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
  if (!match) {
    console.warn('Rejected box photo payload without valid data URL prefix', { boxId });
    return null;
  }

  const mimeType = match[1];
  const base64Payload = match[2];
  const extension = mimeType.split('/')[1] || 'png';
  const { absoluteDir, relativeDir } = resolveBoxMediaDirectory(boxId);
  const filename = `photo.${extension}`;
  const absolutePath = assertPathWithinRoot(
    MEDIA_UPLOAD_STAGING_DIR,
    path.resolve(absoluteDir, filename),
    { logger: console, operation: 'move-box:persist-photo' }
  );
  const relativePath = path.posix.join(relativeDir, filename);

  try {
    removeExistingBoxMedia(boxId);
    emitMediaAudit({
      action: 'write',
      scope: 'box',
      identifier: { artikelNummer: null, itemUUID: null },
      path: absolutePath,
      root: MEDIA_UPLOAD_STAGING_DIR,
      outcome: 'start',
      reason: 'persist-photo',
    });
    fs.mkdirSync(absoluteDir, { recursive: true });
    const buffer = Buffer.from(base64Payload, 'base64');
    fs.writeFileSync(absolutePath, buffer);
    emitMediaAudit({
      action: 'write',
      scope: 'box',
      identifier: { artikelNummer: null, itemUUID: null },
      path: absolutePath,
      root: MEDIA_UPLOAD_STAGING_DIR,
      outcome: 'success',
      reason: 'persist-photo',
    });
    console.info('Persisted box photo', { boxId, absolutePath });
    return `${BOX_MEDIA_PREFIX}${relativePath}`;
  } catch (err) {
    emitMediaAudit({
      action: 'write',
      scope: 'box',
      identifier: { artikelNummer: null, itemUUID: null },
      path: absolutePath,
      root: MEDIA_UPLOAD_STAGING_DIR,
      outcome: 'error',
      reason: 'persist-failed',
      error: err,
    });
    console.error('Failed to persist box photo', { boxId, err });
    return null;
  }
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(body));
}

const action = defineHttpAction({
  key: 'move-box',
  label: 'Move box',
  appliesTo: () => false,
  matches: (path, method) => /^\/api\/boxes\/[^/]+\/move$/.test(path) && method === 'POST',
  async handle(req: IncomingMessage, res: ServerResponse, ctx: any) {
    try {
      const match = req.url?.match(/^\/api\/boxes\/([^/]+)\/move$/);
      const id = match ? decodeURIComponent(match[1]) : '';
      if (!id) return sendJson(res, 400, { error: 'invalid box id' });
      if (!(await guardWrite(ctx, res, 'box', id))) return;
      const box = await ctx.getBox(id);
      if (!box) return sendJson(res, 404, { error: 'box not found' });
      let raw = '';
      for await (const c of req) raw += c;
      let data: any = {};
      try { data = JSON.parse(raw || '{}'); } catch {}
      const actor = resolveActor(ctx, (data.actor || '').trim());
      if (!actor) return sendJson(res, 400, { error: 'actor is required' });
      const rawLocationValue = typeof data.location === 'string' ? data.location : '';
      const rawLocationIdValue = typeof data.LocationId === 'string' ? data.LocationId : '';
      const locationInput = rawLocationIdValue || rawLocationValue;
      if (rawLocationIdValue && rawLocationValue && rawLocationIdValue !== rawLocationValue) {
        console.warn('[move-box] Conflicting location inputs provided', {
          boxId: id,
          location: rawLocationValue,
          locationId: rawLocationIdValue
        });
      }
      const locationRaw = locationInput.trim().toUpperCase();
      const hasLocation = locationRaw.length > 0;
      const hasLabelField = Object.prototype.hasOwnProperty.call(data, 'Label') ||
        Object.prototype.hasOwnProperty.call(data, 'label');
      const rawLabelValue = typeof data.Label === 'string' ? data.Label : typeof data.label === 'string' ? data.label : '';
      const normalizedLabel = rawLabelValue.trim();
      const labelFromInput = hasLabelField ? (normalizedLabel ? normalizedLabel : null) : null;
      const existingLocationId = typeof box.LocationId === 'string' && box.LocationId.trim()
        ? box.LocationId.trim().toUpperCase()
        : typeof (box as any).Location === 'string' && (box as any).Location.trim()
          ? (box as any).Location.trim().toUpperCase()
          : '';
      const effectiveLocationId = hasLocation ? locationRaw : existingLocationId;
      // Unkatalogisiert boxes hold no catalogued content, so nothing goes into them, and they only sit on shelves.
      if (hasLocation && isUnkatalogisiertBoxId(locationRaw)) {
        return sendJson(res, 400, { error: 'In einen unkatalogisierten Behälter kann nichts eingelagert werden' });
      }
      if (hasLocation && isUnkatalogisiertBoxId(id) && !locationRaw.startsWith('S-')) {
        return sendJson(res, 400, { error: 'Unkatalogisierte Behälter können nur auf ein Regal (S-…) gestellt werden' });
      }
      // Placing a box onto another org's shelf would put it into that org's warehouse.
      if (hasLocation && locationRaw && !(await guardWrite(ctx, res, 'box', locationRaw))) return;
      const fallbackLabel = typeof box.Label === 'string' && box.Label.trim()
        ? box.Label.trim()
        : typeof (box as any).StandortLabel === 'string' && (box as any).StandortLabel.trim()
          ? (box as any).StandortLabel.trim()
          : null;
      const resolvedLabel = effectiveLocationId ? resolveStandortLabel(effectiveLocationId) : null;
      const nextLabel = hasLabelField
        ? labelFromInput
        : hasLocation
          ? (resolvedLabel ?? fallbackLabel ?? null)
          : (fallbackLabel ?? null);

      if (hasLocation && !nextLabel) {
        console.warn('[move-box] Missing label mapping for location', { boxId: id, locationId: locationRaw });
      }
      const hasNotesField = Object.prototype.hasOwnProperty.call(data, 'notes');
      // Only overwrite Notes when the caller sent them: relocate/scan-in send just the location, and
      // used to blank the notes — fatal for unkatalogisiert boxes whose contents live there.
      const notes = hasNotesField
        ? (data.notes ?? '').toString().trim()
        : (typeof box.Notes === 'string' ? box.Notes : '');
      const hasColorField = Object.prototype.hasOwnProperty.call(data, 'color');
      const rawColor = typeof data.color === 'string' ? data.color.trim() : '';
      // Strict #rrggbb: the value lands in an inline style, so anything looser is a CSS-injection foothold.
      if (hasColorField && rawColor && !/^#[0-9a-f]{6}$/i.test(rawColor)) {
        console.warn('[move-box] Rejected invalid color', { boxId: id, color: data.color });
        return sendJson(res, 400, { error: 'color must be #rrggbb' });
      }
      const nextColor: string | null = hasColorField
        ? (rawColor ? rawColor.toLowerCase() : null)
        : (typeof box.Color === 'string' && box.Color ? box.Color : null);
      const hasPhotoField = Object.prototype.hasOwnProperty.call(data, 'photo');
      const removePhoto = data.removePhoto === true;
      const incomingPhoto = hasPhotoField && typeof data.photo === 'string' ? data.photo : null;
      const hasPhotoMutation = removePhoto || (incomingPhoto !== null && incomingPhoto.length > 0);
      let nextPhotoPath: string | null = box.PhotoPath ?? null;
      let photoChanged = false;

      if (removePhoto) {
        removeExistingBoxMedia(id);
        nextPhotoPath = null;
        photoChanged = true;
      }

      if (incomingPhoto) {
        const persisted = persistBoxPhoto(id, incomingPhoto);
        if (persisted) {
          nextPhotoPath = persisted;
          photoChanged = true;
        } else {
          console.error('Failed to persist incoming box photo payload', { boxId: id });
        }
      }

      if (!hasLocation && (hasNotesField || hasPhotoMutation || hasLabelField || hasColorField)) {
        try {
          await withTransaction(async (client) => {
            await client.query(
              `UPDATE boxes SET "Label"=$1, "Notes"=$2, "PhotoPath"=$3, "Color"=$4, "UpdatedAt"=$5 WHERE "BoxID"=$6`,
              [nextLabel ?? null, notes, nextPhotoPath, nextColor, new Date().toISOString(), id]
            );
            await ctx.logEvent({
              Actor: actor,
              EntityType: 'Box',
              EntityId: id,
              Event: 'Note',
              Meta: JSON.stringify({ notes, photoPath: nextPhotoPath, label: nextLabel ?? null, color: nextColor, locationId: effectiveLocationId || null })
            });
          });
          console.info('[move-box] Processed note/photo update', {
            boxId: id,
            actor,
            photoChanged,
            hasNotesField,
            hasLabelField,
            hasColorField
          });
        } catch (noteErr) {
          console.error('Note/photo update failed', noteErr);
          throw noteErr;
        }
        sendJson(res, 200, { ok: true, photoPath: nextPhotoPath, color: nextColor });
        return;
      }

      if (!hasLocation && !effectiveLocationId) {
        return sendJson(res, 400, { error: 'location is required' });
      }

      const effectiveLoc = hasLocation ? locationRaw : effectiveLocationId;
      await withTransaction(async (client) => {
        await client.query(
          `UPDATE boxes SET "LocationId"=$1, "Label"=$2, "Notes"=$3, "PhotoPath"=$4, "Color"=$5, "PlacedBy"=$6, "PlacedAt"=$7, "UpdatedAt"=$8 WHERE "BoxID"=$9`,
          [effectiveLoc, nextLabel ?? null, notes, nextPhotoPath, nextColor, actor, new Date().toISOString(), new Date().toISOString(), id]
        );
        await ctx.logEvent({
          Actor: actor,
          EntityType: 'Box',
          EntityId: id,
          Event: 'Moved',
          Meta: JSON.stringify({ locationId: effectiveLoc, notes, label: nextLabel ?? null, photoPath: nextPhotoPath })
        });
        // items."Location" is a denormalized copy of the box's shelf; without this, items keep the old shelf.
        // UpdatedAt is left alone on purpose: a box move must not mark every contained item for ERP re-export.
        if (!id.toUpperCase().startsWith('S-')) {
          const itemsUpdate = await client.query(
            `UPDATE items SET "Location"=$1 WHERE "BoxID"=$2`,
            [effectiveLoc, id]
          );
          console.info('[move-box] Synced contained item locations', { boxId: id, locationId: effectiveLoc, count: itemsUpdate?.rowCount ?? null });
        }
      });
      console.info('[move-box] Processed move update', {
        boxId: id,
        actor,
        location: hasLocation ? locationRaw : effectiveLocationId,
        photoChanged,
        notesChanged: hasNotesField,
        hasLabelField
      });
      sendJson(res, 200, { ok: true, photoPath: nextPhotoPath, color: nextColor });
    } catch (err) {
      console.error('Move box failed', err);
      sendJson(res, 500, { error: (err as Error).message });
    }
  },
  view: () => '<div class="card"><p class="muted">Move box API</p></div>'
});

export default action;
