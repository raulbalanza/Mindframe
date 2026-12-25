import type { Readable } from "node:stream";
import yauzl from "yauzl";

export interface Zip {
  /** What is in it, by path. Folders themselves are left out. */
  entries: Map<string, { size: number; modified: Date }>;
  open: (name: string) => Promise<Readable>;
  read: (name: string) => Promise<Buffer>;
  close: () => void;
}
export class NotAZipError extends Error {}

/** Most programs write names in UTF-8, but not all of them say so. */
function decodeName(name: string | Buffer): string {
  if (typeof name === "string") return name;
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(name);
  } catch {
    return name.toString("latin1");
  }
}

/** Open a zip file. Fails with NotAZipError when it is something else, and with another error when it is damaged. */
export async function openZip(file: string): Promise<Zip> {
  const zip = await new Promise<yauzl.ZipFile>((resolve, reject) =>
    yauzl.open(file, { lazyEntries: true, autoClose: false, decodeStrings: false }, (error, opened) => (error ? reject(new NotAZipError(error.message)) : resolve(opened!))),
  );
  const found = new Map<string, { size: number; modified: Date; entry: yauzl.Entry }>();
  try {
    await new Promise<void>((resolve, reject) => {
      zip.on("entry", (entry: yauzl.Entry) => {
        const name = decodeName(entry.fileName).normalize("NFC").replaceAll("\\", "/");
        if (!name.endsWith("/") && !name.startsWith("__MACOSX/")) found.set(name, { size: entry.uncompressedSize, modified: entry.getLastModDate(), entry });
        zip.readEntry();
      });
      zip.on("end", () => resolve());
      zip.on("error", reject);
      zip.readEntry();
    });
  } catch (error) {
    zip.close();
    throw error;
  }
  const open = (name: string) =>
    new Promise<Readable>((resolve, reject) => zip.openReadStream(found.get(name)!.entry, (error, stream) => (error ? reject(error) : resolve(stream!))));
  return {
    entries: found,
    open,
    read: async (name) => {
      const chunks: Buffer[] = [];
      for await (const chunk of await open(name)) chunks.push(chunk as Buffer);
      return Buffer.concat(chunks);
    },
    close: () => zip.close(),
  };
}
