import assert from 'node:assert/strict';
import { test } from 'vitest';
import { globalStorageFixture } from '../../../../__tests__/helpers/memory-storage.js';
import { openStorageDb } from '../storage-db.js';
import { storageSchemaIssues } from '../storage-schema.js';

function withDb(
  fixture: ReturnType<typeof globalStorageFixture>,
  run: (db: ReturnType<typeof openStorageDb>) => void,
) {
  const db = openStorageDb(fixture.globalRoot);
  try {
    run(db);
  } finally {
    db.close();
  }
}

test('a clean schema 2 store passes the full contract check', () => {
  const fixture = globalStorageFixture();
  withDb(fixture, (db) => {
    assert.deepEqual(storageSchemaIssues(db), []);
  });
});

test('same columns without CHECK/UNIQUE constraints are rejected', () => {
  const fixture = globalStorageFixture();
  withDb(fixture, (db) => {
    db.exec('PRAGMA foreign_keys = OFF');
    db.exec(`CREATE TABLE memory_documents_clone (
      memory_id TEXT PRIMARY KEY NOT NULL,
      namespace TEXT NOT NULL,
      body_path TEXT NOT NULL,
      type TEXT NOT NULL,
      kind TEXT NOT NULL,
      status TEXT NOT NULL,
      title TEXT NOT NULL,
      summary TEXT NOT NULL DEFAULT '',
      disclosure TEXT NOT NULL,
      relevance_paths TEXT NOT NULL DEFAULT '[]',
      relevance_workstreams TEXT NOT NULL DEFAULT '[]',
      relevance_sessions TEXT NOT NULL DEFAULT '[]',
      source_project TEXT,
      fact_class TEXT,
      retention TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      expires_at TEXT,
      semantic_digest TEXT NOT NULL,
      content_digest TEXT NOT NULL,
      parent_content_digest TEXT,
      revision INTEGER NOT NULL DEFAULT 1
    )`);
    db.exec('INSERT INTO memory_documents_clone SELECT * FROM memory_documents');
    db.exec('DROP TABLE memory_documents');
    db.exec('ALTER TABLE memory_documents_clone RENAME TO memory_documents');
    const issues = storageSchemaIssues(db);
    assert.ok(
      issues.some(
        (issue) => /memory_documents/.test(issue) && /definition|constraint/i.test(issue),
      ),
      issues.join('\n'),
    );
  });
});

test('a drifting foreign key action is rejected', () => {
  const fixture = globalStorageFixture();
  withDb(fixture, (db) => {
    db.exec('PRAGMA foreign_keys = OFF');
    db.exec(`CREATE TABLE memory_sources_clone (
      memory_id TEXT NOT NULL REFERENCES memory_documents(memory_id) ON DELETE SET NULL,
      source_ref TEXT NOT NULL,
      source_project TEXT,
      anchor_digest TEXT,
      PRIMARY KEY (memory_id, source_ref)
    )`);
    db.exec('INSERT INTO memory_sources_clone SELECT * FROM memory_sources');
    db.exec('DROP TABLE memory_sources');
    db.exec('ALTER TABLE memory_sources_clone RENAME TO memory_sources');
    const issues = storageSchemaIssues(db);
    assert.ok(
      issues.some((issue) => /memory_sources/.test(issue) && /definition|constraint/i.test(issue)),
      issues.join('\n'),
    );
  });
});

test('a missing or altered index is rejected', () => {
  const fixture = globalStorageFixture();
  withDb(fixture, (db) => {
    db.exec('DROP INDEX idx_documents_semantic');
    const missing = storageSchemaIssues(db);
    assert.ok(
      missing.some((issue) => /idx_documents_semantic/.test(issue)),
      missing.join('\n'),
    );
    db.exec('CREATE INDEX idx_documents_semantic ON memory_documents(semantic_digest, memory_id)');
    const altered = storageSchemaIssues(db);
    assert.ok(
      altered.some((issue) => /idx_documents_semantic/.test(issue)),
      altered.join('\n'),
    );
  });
});
