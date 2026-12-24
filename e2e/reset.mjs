// Empties the test database and the test bucket. Refuses anything that is not called "e2e".
import { CreateBucketCommand, DeleteObjectsCommand, ListObjectsV2Command, S3Client } from "@aws-sdk/client-s3";
import pg from "pg";

const url = new URL(process.env.DATABASE_URL);
if (url.pathname !== "/e2e") throw new Error(`Refusing to empty ${url.pathname}; the test database must be called "e2e".`);
const admin = new pg.Client({ connectionString: Object.assign(new URL(url), { pathname: "/postgres" }).href });
await admin.connect();
const { rowCount } = await admin.query("select 1 from pg_database where datname = 'e2e'");
if (!rowCount) await admin.query("create database e2e");
await admin.end();
const client = new pg.Client({ connectionString: url.href });
await client.connect();
await client.query("drop schema if exists public cascade; drop schema if exists drizzle cascade; create schema public");
await client.end();

const { S3_ENDPOINT, S3_BUCKET: Bucket, S3_ACCESS_KEY, S3_SECRET_KEY } = process.env;
if (Bucket) {
  if (Bucket !== "e2e") throw new Error(`Refusing to empty the bucket ${Bucket}; the test bucket must be called "e2e".`);
  const s3 = new S3Client({ endpoint: S3_ENDPOINT, region: "garage", forcePathStyle: true, credentials: { accessKeyId: S3_ACCESS_KEY, secretAccessKey: S3_SECRET_KEY } });
  await s3.send(new CreateBucketCommand({ Bucket })).catch((error) => {
    if (!/^BucketAlready/.test(error.name)) throw error;
  });
  for (;;) {
    const { Contents = [] } = await s3.send(new ListObjectsV2Command({ Bucket }));
    if (!Contents.length) break;
    await s3.send(new DeleteObjectsCommand({ Bucket, Delete: { Objects: Contents.map(({ Key }) => ({ Key })) } }));
  }
}
