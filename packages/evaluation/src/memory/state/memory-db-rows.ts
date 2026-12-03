/** Schema-2 Memory store row shapes observed by the independent read-only reader.
 * Durable status/relations live in SQLite (`memory_documents`, `profile_entries`,
 * `memory_links`, `memory_sources`, `core_entries`, ...), not in Markdown body
 * frontmatter. Bodies carry only the schema-2 identity frontmatter.
 */
export interface DocumentRow {
  memory_id: string;
  namespace: string;
  body_path: string;
  type: string;
  kind: string;
  status: string;
  title: string;
  summary: string;
  disclosure: string;
  source_project: string | null;
  fact_class: string | null;
  retention: string | null;
  created_at: string;
  updated_at: string;
  expires_at: string | null;
  semantic_digest: string;
  content_digest: string;
  parent_content_digest: string | null;
  revision: number;
}
export interface SourceRow {
  memory_id: string;
  source_ref: string;
  source_project: string | null;
  anchor_digest: string | null;
}
export interface LinkRow {
  source_memory_id: string;
  target_memory_id: string;
  relation: string;
}
export interface ProfileRow {
  key: string;
  value: string;
  evidence: string;
  confidence: string;
  source_ref: string;
  created_at: string;
  updated_at: string;
  content_digest: string;
  parent_content_digest: string | null;
  revision: number;
}
export interface CoreRow {
  reference: string;
  entry_kind: string;
  memory_id: string | null;
  profile_key: string | null;
  namespace: string;
  section: string;
  rank: number;
  note: string;
  rebuilt_at: string;
}
export interface CaptureEventRow {
  event_id: string;
  run_id: string;
  namespace: string | null;
  candidate_kind: string | null;
  candidate_digest: string | null;
  outcome: string;
  reason_code: string;
  memory_id: string | null;
  occurred_at: string;
}
export interface SettingRow {
  key: string;
  value: string;
}
export interface HandoffClaimRow {
  claim_id: string;
  session_base: string;
  handoff_generation: number;
  owner_session: string;
  state: string;
  memory_id: string | null;
}
export interface DeletionControlRow {
  control_id: string;
  namespace: string;
  memory_id: string;
  content_digest: string;
  proposal_id: string;
  control_digest: string;
}
export interface StorageOperationRow {
  operation_id: string;
  phase: string;
  memory_id: string;
  namespace: string;
  body_path: string;
  content_digest: string;
  body_file_digest: string;
}
export interface BodyObservation {
  present: boolean;
  sha256: string | null;
  memoryId: string | null;
  schemaVersion: number | null;
}
export interface MemoryStoreProjection {
  present: boolean;
  documents: DocumentRow[];
  sources: SourceRow[];
  links: LinkRow[];
  profile: ProfileRow[];
  core: CoreRow[];
  captureEvents: CaptureEventRow[];
  settings: SettingRow[];
  handoffClaims: HandoffClaimRow[];
  deletionControls: DeletionControlRow[];
  storageOperations: StorageOperationRow[];
  bodies: Record<string, BodyObservation>;
  /** Relative paths of symbolic links planted in the managed layout (fault triggers).
   *  Observed read-only without following; never part of the durable digest. */
  layoutSymlinks: string[];
}
