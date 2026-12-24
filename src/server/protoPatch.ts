import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { atomicWriteFile, createRotatedBackup, type GeminiPaths } from './paths.js';

export interface WireField {
  field: number;
  wireType: number;
  varintVal?: bigint;
  fixedBytes?: Buffer;
  lenBytes?: Buffer;
}

function encodeVarint(value: number | bigint): Buffer {
  let v = typeof value === 'bigint' ? value : BigInt(value);
  const out: number[] = [];
  do {
    let byte = Number(v & 0x7fn);
    v >>= 7n;
    if (v > 0n) byte |= 0x80;
    out.push(byte);
  } while (v > 0n);
  return Buffer.from(out);
}

function readVarint(buf: Buffer, offset: number): { value: bigint; next: number } {
  let value = 0n;
  let shift = 0n;
  let pos = offset;
  while (pos < buf.length) {
    const b = buf[pos++];
    value |= BigInt(b & 0x7f) << shift;
    if ((b & 0x80) === 0) return { value, next: pos };
    shift += 7n;
    if (shift > 70n) throw new Error('Malformed protobuf varint');
  }
  throw new Error('Truncated protobuf varint');
}

export function decodeWireFields(buf: Buffer): WireField[] {
  const fields: WireField[] = [];
  let pos = 0;
  while (pos < buf.length) {
    const tag = readVarint(buf, pos);
    pos = tag.next;
    const field = Number(tag.value >> 3n);
    const wireType = Number(tag.value & 7n);
    if (field <= 0) throw new Error(`Invalid protobuf field number: ${field}`);
    if (wireType === 0) {
      const val = readVarint(buf, pos);
      pos = val.next;
      fields.push({ field, wireType, varintVal: val.value });
    } else if (wireType === 1) {
      if (pos + 8 > buf.length) throw new Error('Truncated 64-bit protobuf field');
      fields.push({ field, wireType, fixedBytes: buf.subarray(pos, pos + 8) });
      pos += 8;
    } else if (wireType === 2) {
      const len = readVarint(buf, pos);
      const n = Number(len.value);
      pos = len.next;
      if (n < 0 || pos + n > buf.length) throw new Error('Truncated length-delimited protobuf field');
      fields.push({ field, wireType, lenBytes: buf.subarray(pos, pos + n) });
      pos += n;
    } else if (wireType === 5) {
      if (pos + 4 > buf.length) throw new Error('Truncated 32-bit protobuf field');
      fields.push({ field, wireType, fixedBytes: buf.subarray(pos, pos + 4) });
      pos += 4;
    } else {
      throw new Error(`Unsupported protobuf wireType: ${wireType}`);
    }
  }
  return fields;
}

export function encodeWireFields(fields: WireField[]): Buffer {
  const chunks: Buffer[] = [];
  for (const f of fields) {
    chunks.push(encodeVarint((BigInt(f.field) << 3n) | BigInt(f.wireType)));
    if (f.wireType === 0) {
      chunks.push(encodeVarint(f.varintVal ?? 0n));
    } else if (f.wireType === 2) {
      const payload = f.lenBytes ?? Buffer.alloc(0);
      chunks.push(encodeVarint(payload.length));
      chunks.push(payload);
    } else if (f.fixedBytes) {
      chunks.push(f.fixedBytes);
    }
  }
  return Buffer.concat(chunks);
}

function upsertBytesField(fields: WireField[], fieldNum: number, payload: Buffer | null): WireField[] {
  const filtered = fields.filter((f) => f.field !== fieldNum);
  if (payload !== null) {
    filtered.push({ field: fieldNum, wireType: 2, lenBytes: payload });
  }
  return filtered;
}

function patchUriHolder(raw: Buffer | undefined, workspaceUri: string): Buffer | null {
  if (!workspaceUri) {
    if (!raw) return null;
    const fields = decodeWireFields(raw).filter((f) => f.field !== 1);
    return fields.length > 0 ? encodeWireFields(fields) : null;
  }
  const fields = raw ? decodeWireFields(raw) : [];
  return encodeWireFields(upsertBytesField(fields, 1, Buffer.from(workspaceUri, 'utf8')));
}

function patchTrajectoryMetaFields(
  fields: WireField[],
  opts: { projectId?: string; workspaceUri?: string },
): WireField[] {
  let next = fields;
  if (opts.workspaceUri !== undefined) {
    const existingF1 = next.find((f) => f.field === 1 && f.wireType === 2);
    if (existingF1 || opts.workspaceUri) {
      next = upsertBytesField(next, 1, patchUriHolder(existingF1?.lenBytes, opts.workspaceUri));
    }
    next = upsertBytesField(
      next,
      7,
      opts.workspaceUri ? Buffer.from(opts.workspaceUri, 'utf8') : null,
    );
  }
  if (opts.projectId !== undefined) {
    next = upsertBytesField(
      next,
      18,
      opts.projectId ? Buffer.from(opts.projectId, 'utf8') : null,
    );
  }
  return next;
}

export function patchConversationSummaryProto(
  rawInput: Uint8Array | Buffer,
  opts: { projectId?: string; workspaceUri?: string },
): Buffer {
  const buf = Buffer.isBuffer(rawInput) ? rawInput : Buffer.from(rawInput);
  if (buf.length === 0) return buf;
  let top = decodeWireFields(buf);

  if (opts.workspaceUri !== undefined) {
    const existingF9 = top.find((f) => f.field === 9 && f.wireType === 2);
    if (existingF9 || opts.workspaceUri) {
      top = upsertBytesField(top, 9, patchUriHolder(existingF9?.lenBytes, opts.workspaceUri));
    }
  }
  if (opts.projectId !== undefined || opts.workspaceUri !== undefined) {
    const existingF17 = top.find((f) => f.field === 17 && f.wireType === 2);
    const f17Fields = existingF17?.lenBytes ? decodeWireFields(existingF17.lenBytes) : [];
    top = upsertBytesField(top, 17, encodeWireFields(patchTrajectoryMetaFields(f17Fields, opts)));
  }
  return encodeWireFields(top);
}

export function patchTrajectoryMetadataProto(
  rawInput: Uint8Array | Buffer,
  opts: { projectId?: string; workspaceUri?: string },
): Buffer {
  const buf = Buffer.isBuffer(rawInput) ? rawInput : Buffer.from(rawInput);
  if (buf.length === 0) return buf;
  return encodeWireFields(patchTrajectoryMetaFields(decodeWireFields(buf), opts));
}

export function extractTrajectoryLinkFromProto(rawInput: Uint8Array | Buffer): {
  parentConversationId?: string;
  rootConversationId?: string;
} {
  const buf = Buffer.isBuffer(rawInput) ? rawInput : Buffer.from(rawInput);
  if (buf.length === 0) return {};
  try {
    const top = decodeWireFields(buf);
    const f17 = top.find((f) => f.field === 17 && f.wireType === 2 && f.lenBytes);
    if (!f17?.lenBytes) return {};
    const sub = decodeWireFields(f17.lenBytes);
    const f5 = sub.find((s) => s.field === 5 && s.wireType === 2 && s.lenBytes);
    const f6 = sub.find((s) => s.field === 6 && s.wireType === 2 && s.lenBytes);
    const parentConversationId = f5?.lenBytes?.toString('utf8').trim() || undefined;
    const rootConversationId = f6?.lenBytes?.toString('utf8').trim() || undefined;
    return { parentConversationId, rootConversationId };
  } catch {
    return {};
  }
}

export function extractSummaryPreviewFromProto(rawInput: Uint8Array | Buffer): string {
  const buf = Buffer.isBuffer(rawInput) ? rawInput : Buffer.from(rawInput);
  if (buf.length === 0) return '';
  try {
    const top = decodeWireFields(buf);
    // Field 16 or 12 or 1 often holds user summary / title text depending on version; scan safe UTF-8 strings > 12 chars
    const candidates: string[] = [];
    for (const f of top) {
      if (f.wireType === 2 && f.lenBytes && f.lenBytes.length >= 6 && f.lenBytes.length <= 600) {
        const txt = f.lenBytes.toString('utf8');
        if (!txt.includes('\ufffd') && /^[\p{L}\p{N}\p{P}\p{S}\s]+$/u.test(txt)) {
          if (!/^[0-9a-f-]{32,}$/i.test(txt) && !txt.startsWith('file://')) {
            candidates.push(txt.trim());
          }
        }
      }
    }
    return candidates.sort((a, b) => b.length - a.length)[0] || '';
  } catch {
    return '';
  }
}

export function updateHubSummariesProto(
  protoPath: string,
  updatesByConvId: Map<string, { projectId?: string; workspaceUri?: string }>,
): number {
  if (!fs.existsSync(protoPath) || updatesByConvId.size === 0) return 0;
  try {
    const lowerMap = new Map(
      Array.from(updatesByConvId.entries(), ([id, v]) => [id.toLowerCase(), v]),
    );
    const buf = fs.readFileSync(protoPath);
    const top = decodeWireFields(buf);
    const nextTop: WireField[] = [];
    let updated = 0;

    for (const f of top) {
      if (f.field === 1 && f.wireType === 2 && f.lenBytes) {
        const entryFields = decodeWireFields(f.lenBytes);
        const keyF = entryFields.find((sub) => sub.field === 1 && sub.wireType === 2);
        const keyId = keyF?.lenBytes?.toString('utf8').trim().toLowerCase();
        const target = keyId ? lowerMap.get(keyId) : undefined;
        if (target) {
          const valF = entryFields.find((sub) => sub.field === 2 && sub.wireType === 2);
          if (valF?.lenBytes) {
            const patchedRaw = patchConversationSummaryProto(valF.lenBytes, target);
            const nextEntry = entryFields.filter((sub) => sub.field !== 2);
            nextEntry.push({ field: 2, wireType: 2, lenBytes: patchedRaw });
            nextTop.push({ ...f, lenBytes: encodeWireFields(nextEntry) });
            updated += 1;
            continue;
          }
        }
      }
      nextTop.push(f);
    }

    if (updated > 0) {
      createRotatedBackup(protoPath, 3);
      atomicWriteFile(protoPath, encodeWireFields(nextTop));
    }
    return updated;
  } catch {
    return 0;
  }
}

export function patchTrajectoryDbFiles(
  paths: Pick<GeminiPaths, 'conversationsDir' | 'cliDir'>,
  updates: Array<{ conversationId: string; projectId: string; workspaceUri: string }>,
): number {
  let updatedCount = 0;
  const dirs = [paths.conversationsDir, path.join(paths.cliDir, 'conversations')];
  for (const item of updates) {
    for (const dir of dirs) {
      const dbPath = path.join(dir, `${item.conversationId}.db`);
      if (!fs.existsSync(dbPath)) continue;
      try {
        const ro = new DatabaseSync(dbPath, { readOnly: true });
        let rows: Array<{ id: string; data?: Uint8Array | null }> = [];
        try {
          rows = ro.prepare('SELECT id, data FROM trajectory_metadata_blob').all() as Array<{
            id: string;
            data?: Uint8Array | null;
          }>;
        } catch {
          rows = [];
        } finally {
          ro.close();
        }
        const valid = rows.filter((r) => r.data && r.data.length > 0);
        if (valid.length === 0) continue;

        createRotatedBackup(dbPath, 3);
        const rw = new DatabaseSync(dbPath);
        try {
          rw.exec('PRAGMA busy_timeout = 5000;');
          rw.exec('BEGIN IMMEDIATE;');
          const stmt = rw.prepare('UPDATE trajectory_metadata_blob SET data = ? WHERE id = ?');
          for (const r of valid) {
            stmt.run(
              patchTrajectoryMetadataProto(r.data!, {
                projectId: item.projectId,
                workspaceUri: item.workspaceUri,
              }),
              r.id,
            );
          }
          rw.exec('COMMIT;');
          try {
            rw.exec('PRAGMA wal_checkpoint(TRUNCATE);');
          } catch {
            // ignore
          }
        } catch (err) {
          try {
            rw.exec('ROLLBACK;');
          } catch {
            // ignore
          }
          throw err;
        } finally {
          rw.close();
        }
        updatedCount += 1;
      } catch {
        // non-fatal if locked
      }
    }
  }
  return updatedCount;
}
