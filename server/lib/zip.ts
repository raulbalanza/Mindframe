import { Readable } from "node:stream";
import { Zip, ZipDeflate, ZipPassThrough, strToU8 } from "fflate";

export interface ZipEntry {
  path: string;
  /** Text is compressed. Files are not, because most kinds are already. */
  content: string | Readable;
  modified?: Date;
}

/** A title that can be used as the name of a file. */
export const cleanName = (title: string) =>
  (title || "Untitled").normalize("NFC").replace(/[/\\?%*:|"<>\u0000-\u001f]/g, " ").replace(/\s+/g, " ").replace(/^\.+/, "").trim().slice(0, 80) || "Untitled";

async function* write(entries: AsyncIterable<ZipEntry>): AsyncGenerator<Uint8Array> {
  const ready: Uint8Array[] = [];
  const zip = new Zip((error, chunk) => {
    if (error) throw error;
    ready.push(chunk);
  });
  for await (const { path, content, modified } of entries) {
    const entry = typeof content === "string" ? new ZipDeflate(path, { level: 6 }) : new ZipPassThrough(path);
    entry.mtime = modified ?? new Date();
    zip.add(entry);
    if (typeof content === "string") entry.push(strToU8(content), true);
    else {
      for await (const chunk of content) {
        entry.push(new Uint8Array(chunk as Buffer));
        yield* ready.splice(0);
      }
      entry.push(new Uint8Array(0), true);
    }
    yield* ready.splice(0);
  }
  zip.end();
  yield* ready;
}

/** Entries are made only as fast as the zip is read, and no longer when nobody reads it anymore. */
export const zipStream = (entries: AsyncIterable<ZipEntry>): Readable => Readable.from(write(entries), { objectMode: false });
