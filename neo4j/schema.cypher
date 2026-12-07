// Knowledge graph for traceability. Run once in Neo4j Aura (Query tab),
// or let `npm run graph` apply it automatically.
//
// (:Query)-[:RELEVANT_CASE|RELEVANT_STATUTE]->(:Case|:Statute)   train-split gold labels only
// (:Session)-[:FOR_QUERY]->(:Query)
// (:Session)-[:TRIED {step}]->(:Phrase)-[:SURFACED]->(:Case)
// (:Session)-[:FOUND_RELEVANT]->(:Case|:Statute)
// (:Session|:Case)-[:ABOUT]->(:Issue)
// (:Case)-[:MENTIONS]->(:Provision)                               e.g. "Section 302 IPC"
// (:Case|:Statute|:Session)-[:HAS_CHUNK]->(:Chunk)
// Provenance written by the app for every answer:
// (:Answer)-[:SUPPORTED_BY]->(:Chunk), (:Answer)-[:RECOMMENDS]->(:Case|:Statute),
// (:Answer)-[:SUGGESTS]->(:Phrase), (:Answer)-[:USED_SESSION]->(:Session)

CREATE CONSTRAINT case_id IF NOT EXISTS FOR (n:Case) REQUIRE n.id IS UNIQUE;
CREATE CONSTRAINT statute_id IF NOT EXISTS FOR (n:Statute) REQUIRE n.id IS UNIQUE;
CREATE CONSTRAINT query_id IF NOT EXISTS FOR (n:Query) REQUIRE n.id IS UNIQUE;
CREATE CONSTRAINT session_id IF NOT EXISTS FOR (n:Session) REQUIRE n.id IS UNIQUE;
CREATE CONSTRAINT phrase_text IF NOT EXISTS FOR (n:Phrase) REQUIRE n.text IS UNIQUE;
CREATE CONSTRAINT issue_name IF NOT EXISTS FOR (n:Issue) REQUIRE n.name IS UNIQUE;
CREATE CONSTRAINT provision_name IF NOT EXISTS FOR (n:Provision) REQUIRE n.name IS UNIQUE;
CREATE CONSTRAINT chunk_id IF NOT EXISTS FOR (n:Chunk) REQUIRE n.id IS UNIQUE;
CREATE CONSTRAINT answer_id IF NOT EXISTS FOR (n:Answer) REQUIRE n.id IS UNIQUE;
CREATE FULLTEXT INDEX issue_ft IF NOT EXISTS FOR (n:Issue) ON EACH [n.name];
CREATE FULLTEXT INDEX phrase_ft IF NOT EXISTS FOR (n:Phrase) ON EACH [n.text];
