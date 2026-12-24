import { randomUUID } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, open, rename, rm } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { DeleteObjectCommand, GetObjectCommand, HeadBucketCommand, NoSuchKey, S3Client } from "@aws-sdk/client-s3";
import { Upload } from "@aws-sdk/lib-storage";
import type { Env } from "../env.ts";

export class MissingFileError extends Error {}

/** Where uploaded files are kept. Who may see them is decided before anything is read from here. */
export interface Storage {
  /** For the log. */
  place: string;
  /** Fails when files cannot be kept here right now. */
  check(): Promise<void>;
  write(source: Readable): Promise<{ key: string; size: number }>;
  /** Both ends of the range are included. Fails with MissingFileError when there is no such file. */
  read(key: string, range?: { start: number; end: number }): Promise<Readable>;
  remove(key: string): Promise<void>;
}

const newKey = () => randomUUID();
function objectName(key: string): string {
  if (!/^[0-9a-f-]{36}$/.test(key)) throw new Error("Not a storage key");
  return `files/${key.slice(0, 2)}/${key}`;
}
/** The same bytes, counted as they pass. */
function counted(source: Readable): { stream: Readable; size: () => number } {
  let size = 0;
  const count = async function* () {
    for await (const chunk of source as AsyncIterable<Buffer>) {
      size += chunk.length;
      yield chunk;
    }
  };
  return { stream: Readable.from(count(), { objectMode: false }), size: () => size };
}

/** Garage, or another server that speaks S3. */
class S3Storage implements Storage {
  place: string;
  private client: S3Client;

  constructor(
    private bucket: string,
    options: { endpoint: string; region: string; accessKeyId: string; secretAccessKey: string },
  ) {
    this.place = `the bucket "${bucket}" at ${options.endpoint}`;
    this.client = new S3Client({
      endpoint: options.endpoint,
      region: options.region,
      credentials: { accessKeyId: options.accessKeyId, secretAccessKey: options.secretAccessKey },
      // Bucket names in the host name would need DNS entries.
      forcePathStyle: true,
      // Not every S3 server knows the newer checksums.
      requestChecksumCalculation: "WHEN_REQUIRED",
      responseChecksumValidation: "WHEN_REQUIRED",
      requestHandler: { connectionTimeout: 5000 },
    });
  }

  async check() {
    await this.client.send(new HeadBucketCommand({ Bucket: this.bucket }));
  }

  async write(source: Readable) {
    const key = newKey();
    const { stream, size } = counted(source);
    // The size is not known in advance, so large files go up in parts.
    await new Upload({ client: this.client, params: { Bucket: this.bucket, Key: objectName(key), Body: stream } }).done();
    return { key, size: size() };
  }

  async read(key: string, range?: { start: number; end: number }) {
    try {
      const { Body } = await this.client.send(
        new GetObjectCommand({ Bucket: this.bucket, Key: objectName(key), Range: range && `bytes=${range.start}-${range.end}` }),
      );
      return Body as Readable;
    } catch (error) {
      if (error instanceof NoSuchKey) throw new MissingFileError();
      throw error;
    }
  }

  async remove(key: string) {
    await this.client.send(new DeleteObjectCommand({ Bucket: this.bucket, Key: objectName(key) }));
  }
}

/** A folder on this computer. */
class FolderStorage implements Storage {
  constructor(public place: string) {}

  private path(key: string): string {
    return path.join(this.place, objectName(key));
  }

  async check() {
    await mkdir(this.place, { recursive: true });
  }

  async write(source: Readable) {
    const key = newKey();
    const target = this.path(key);
    const partial = `${target}.partial`;
    const { stream, size } = counted(source);
    try {
      await mkdir(path.dirname(target), { recursive: true });
      await pipeline(stream, createWriteStream(partial));
      await rename(partial, target);
    } catch (error) {
      await rm(partial, { force: true });
      throw error;
    }
    return { key, size: size() };
  }

  async read(key: string, range?: { start: number; end: number }) {
    const file = await open(this.path(key)).catch((error: NodeJS.ErrnoException) => {
      throw error.code === "ENOENT" ? new MissingFileError() : error;
    });
    return file.createReadStream(range);
  }

  async remove(key: string) {
    await rm(this.path(key), { force: true });
  }
}

export function createStorage(env: Env): Storage {
  const { S3_ENDPOINT, S3_BUCKET, S3_ACCESS_KEY, S3_SECRET_KEY } = env;
  if (S3_ENDPOINT && S3_BUCKET && S3_ACCESS_KEY && S3_SECRET_KEY) {
    return new S3Storage(S3_BUCKET, { endpoint: S3_ENDPOINT, region: env.S3_REGION, accessKeyId: S3_ACCESS_KEY, secretAccessKey: S3_SECRET_KEY });
  }
  return new FolderStorage(path.resolve(env.DATA_DIR));
}

/** Remove files nothing refers to any more. A file that stays behind takes up space but does no harm, so this never fails. */
export async function removeFiles(storage: Storage, keys: string[]): Promise<void> {
  for (const key of keys) await storage.remove(key).catch((error) => console.error(`The file ${key} could not be removed:`, error));
}
