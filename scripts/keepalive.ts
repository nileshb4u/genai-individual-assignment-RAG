/** Pings Supabase and Neo4j so free tiers do not pause from inactivity (run daily by GitHub Actions). */
import "./env";
import { config } from "../lib/config";
import { db, must } from "../lib/db";
import { closeGraph, cypher } from "../lib/graph";

async function main() {
  const rows = must(await db().from("documents").select("id").limit(1), "supabase ping");
  console.log(`supabase ok (${rows?.length ?? 0} row)`);
  if (config.neo4j.enabled()) {
    const [r] = await cypher<{ n: number }>("MATCH (n) RETURN count(n) AS n");
    console.log(`neo4j ok (${r?.n} nodes)`);
    await closeGraph();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
