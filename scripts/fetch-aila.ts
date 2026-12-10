/**
 * Downloads the AILA zip you uploaded to Supabase Storage, so the KB can be
 * built in GitHub Actions without a local machine.
 *
 *   npm run fetch-aila -- --file aila.zip --out data/aila.zip
 */
import fs from "node:fs";
import path from "node:path";
import { flag } from "./env";
import { config } from "../lib/config";
import { db } from "../lib/db";

async function main() {
  const file = flag("file", "aila.zip")!;
  const out = flag("out", "data/aila.zip")!;
  const bucket = config.supabase.bucket();
  const { data, error } = await db().storage.from(bucket).download(file);
  if (error || !data) {
    const { data: list } = await db().storage.from(bucket).list("", { limit: 50 });
    const names = (list ?? []).map((f) => f.name).join(", ") || "(empty)";
    throw new Error(`Could not download "${file}" from bucket "${bucket}": ${error?.message ?? "no data"}. Files in the bucket root: ${names}`);
  }
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, Buffer.from(await data.arrayBuffer()));
  console.log(`Saved ${out} (${(fs.statSync(out).size / 1e6).toFixed(1)} MB)`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
