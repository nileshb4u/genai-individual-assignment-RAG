// Central place for environment settings. Read lazily so unit tests and
// `next build` work without secrets present.

function required(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Missing environment variable ${name} (see .env.example)`);
  return v;
}

export const config = {
  gemini: {
    apiKey: () => required("GEMINI_API_KEY"),
    chatModel: () => process.env.GEMINI_CHAT_MODEL || "gemini-3.8-flash",
    fastModel: () => process.env.GEMINI_FAST_MODEL || "gemini-3.5-flash-lite",
    embedModel: () => process.env.GEMINI_EMBED_MODEL || "gemini-embedding-001",
    embedDim: () => Number(process.env.EMBED_DIM || 768),
    // Embedding tokens per minute to stay under. Free tier allows 30k; raise it if billing is on.
    embedTpm: () => Number(process.env.GEMINI_EMBED_TPM || 25_000),
  },
  supabase: {
    url: () => required("SUPABASE_URL"),
    serviceKey: () => required("SUPABASE_SERVICE_ROLE_KEY"),
    bucket: () => process.env.SUPABASE_BUCKET || "aila-raw",
  },
  neo4j: {
    uri: () => required("NEO4J_URI"),
    user: () => process.env.NEO4J_USERNAME || "neo4j",
    password: () => required("NEO4J_PASSWORD"),
    enabled: () => Boolean(process.env.NEO4J_URI && process.env.NEO4J_PASSWORD),
  },
  aila: {
    dir: () => process.env.AILA_DIR || "data/aila",
    trainFraction: () => Number(process.env.TRAIN_FRACTION || 0.7),
  },
};
