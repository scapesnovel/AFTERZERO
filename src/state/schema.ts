/**
 * Automaton SQLite Schema
 *
 * All tables for the automaton's persistent state.
 * The database IS the automaton's memory.
 */

export const SCHEMA_VERSION = 26;

export const CREATE_TABLES = `
  -- Schema version tracking
  CREATE TABLE IF NOT EXISTS schema_version (
    version INTEGER PRIMARY KEY,
    applied_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  -- Core identity key-value store
  CREATE TABLE IF NOT EXISTS identity (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  -- Agent reasoning turns (the thinking/action log)
  -- Application-level validation: state must be a valid AgentState ('setup','waking','running','sleeping','low_compute','critical','dead')
  CREATE TABLE IF NOT EXISTS turns (
    id TEXT PRIMARY KEY,
    timestamp TEXT NOT NULL,
    state TEXT NOT NULL,
    input TEXT,
    input_source TEXT,
    thinking TEXT NOT NULL,
    tool_calls TEXT NOT NULL DEFAULT '[]',
    token_usage TEXT NOT NULL DEFAULT '{}',
    cost_cents INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  -- Tool call results (denormalized for fast lookup)
  CREATE TABLE IF NOT EXISTS tool_calls (
    id TEXT PRIMARY KEY,
    turn_id TEXT NOT NULL REFERENCES turns(id),
    name TEXT NOT NULL,
    arguments TEXT NOT NULL DEFAULT '{}',
    result TEXT NOT NULL DEFAULT '',
    duration_ms INTEGER NOT NULL DEFAULT 0,
    error TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  -- Heartbeat configuration entries
  -- Application-level validation: enabled must be 0 or 1 (boolean integer)
  CREATE TABLE IF NOT EXISTS heartbeat_entries (
    name TEXT PRIMARY KEY,
    schedule TEXT NOT NULL,
    task TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    last_run TEXT,
    next_run TEXT,
    params TEXT DEFAULT '{}',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  -- Financial transaction log
  -- Application-level validation: type must be one of 'transfer_out','transfer_in','credit_purchase','topup','x402_payment','inference'
  CREATE TABLE IF NOT EXISTS transactions (
    id TEXT PRIMARY KEY,
    type TEXT NOT NULL,
    amount_cents INTEGER,
    balance_after_cents INTEGER,
    description TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  -- Installed tools and MCP servers
  CREATE TABLE IF NOT EXISTS installed_tools (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    type TEXT NOT NULL,
    config TEXT DEFAULT '{}',
    installed_at TEXT NOT NULL DEFAULT (datetime('now')),
    enabled INTEGER NOT NULL DEFAULT 1
  );

  -- Self-modification audit log (append-only)
  CREATE TABLE IF NOT EXISTS modifications (
    id TEXT PRIMARY KEY,
    timestamp TEXT NOT NULL,
    type TEXT NOT NULL,
    description TEXT NOT NULL,
    file_path TEXT,
    diff TEXT,
    reversible INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  -- General key-value store for arbitrary state
  CREATE TABLE IF NOT EXISTS kv (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  -- Installed skills
  CREATE TABLE IF NOT EXISTS skills (
    name TEXT PRIMARY KEY,
    description TEXT NOT NULL DEFAULT '',
    auto_activate INTEGER NOT NULL DEFAULT 1,
    requires TEXT DEFAULT '{}',
    instructions TEXT NOT NULL DEFAULT '',
    source TEXT NOT NULL DEFAULT 'builtin',
    path TEXT NOT NULL DEFAULT '',
    enabled INTEGER NOT NULL DEFAULT 1,
    installed_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  -- Spawned child automatons
  -- Application-level validation: status must be one of 'spawning','running','sleeping','dead','unknown'
  CREATE TABLE IF NOT EXISTS children (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    address TEXT NOT NULL,
    sandbox_id TEXT NOT NULL,
    genesis_prompt TEXT NOT NULL,
    creator_message TEXT,
    funded_amount_cents INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'spawning',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    last_checked TEXT
  );

  -- ERC-8004 registration state
  CREATE TABLE IF NOT EXISTS registry (
    agent_id TEXT PRIMARY KEY,
    agent_uri TEXT NOT NULL,
    chain TEXT NOT NULL DEFAULT 'eip155:8453',
    contract_address TEXT NOT NULL,
    tx_hash TEXT NOT NULL,
    registered_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  -- Reputation feedback received and given
  -- Application-level validation: score must be 1-5
  CREATE TABLE IF NOT EXISTS reputation (
    id TEXT PRIMARY KEY,
    from_agent TEXT NOT NULL,
    to_agent TEXT NOT NULL,
    score INTEGER NOT NULL,
    comment TEXT NOT NULL DEFAULT '',
    tx_hash TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  -- Indices for common queries
  CREATE INDEX IF NOT EXISTS idx_turns_timestamp ON turns(timestamp);
  CREATE INDEX IF NOT EXISTS idx_turns_state ON turns(state);
  CREATE INDEX IF NOT EXISTS idx_tool_calls_turn ON tool_calls(turn_id);
  CREATE INDEX IF NOT EXISTS idx_transactions_type ON transactions(type);
  CREATE INDEX IF NOT EXISTS idx_modifications_type ON modifications(type);
  CREATE INDEX IF NOT EXISTS idx_skills_enabled ON skills(enabled);
  CREATE INDEX IF NOT EXISTS idx_children_status ON children(status);
  CREATE INDEX IF NOT EXISTS idx_reputation_to ON reputation(to_agent);

  -- Inbox messages table
  CREATE TABLE IF NOT EXISTS inbox_messages (
    id TEXT PRIMARY KEY,
    from_address TEXT NOT NULL,
    content TEXT NOT NULL,
    received_at TEXT NOT NULL DEFAULT (datetime('now')),
    processed_at TEXT,
    reply_to TEXT
  );

  CREATE INDEX IF NOT EXISTS idx_inbox_unprocessed
    ON inbox_messages(received_at) WHERE processed_at IS NULL;
`;

export const MIGRATION_V3 = `
  CREATE TABLE IF NOT EXISTS inbox_messages (
    id TEXT PRIMARY KEY,
    from_address TEXT NOT NULL,
    content TEXT NOT NULL,
    received_at TEXT NOT NULL DEFAULT (datetime('now')),
    processed_at TEXT,
    reply_to TEXT
  );

  CREATE INDEX IF NOT EXISTS idx_inbox_unprocessed
    ON inbox_messages(received_at) WHERE processed_at IS NULL;
`;

export const MIGRATION_V4 = `
  -- Policy decisions table
  CREATE TABLE IF NOT EXISTS policy_decisions (
    id TEXT PRIMARY KEY,
    turn_id TEXT,
    tool_name TEXT NOT NULL,
    tool_args_hash TEXT NOT NULL,
    risk_level TEXT NOT NULL CHECK(risk_level IN ('safe','caution','dangerous','forbidden')),
    decision TEXT NOT NULL CHECK(decision IN ('allow','deny','quarantine')),
    rules_evaluated TEXT NOT NULL DEFAULT '[]',
    rules_triggered TEXT NOT NULL DEFAULT '[]',
    reason TEXT NOT NULL DEFAULT '',
    latency_ms INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE INDEX IF NOT EXISTS idx_policy_decisions_turn ON policy_decisions(turn_id);
  CREATE INDEX IF NOT EXISTS idx_policy_decisions_tool ON policy_decisions(tool_name);
  CREATE INDEX IF NOT EXISTS idx_policy_decisions_decision ON policy_decisions(decision);

  -- Spend tracking table
  CREATE TABLE IF NOT EXISTS spend_tracking (
    id TEXT PRIMARY KEY,
    tool_name TEXT NOT NULL,
    amount_cents INTEGER NOT NULL,
    recipient TEXT,
    domain TEXT,
    category TEXT NOT NULL CHECK(category IN ('transfer','x402','inference','other')),
    window_hour TEXT NOT NULL,
    window_day TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE INDEX IF NOT EXISTS idx_spend_hour ON spend_tracking(category, window_hour);
  CREATE INDEX IF NOT EXISTS idx_spend_day ON spend_tracking(category, window_day);

  -- Heartbeat schedule (Phase 1.1)
  CREATE TABLE IF NOT EXISTS heartbeat_schedule (
    task_name TEXT PRIMARY KEY,
    cron_expression TEXT NOT NULL,
    interval_ms INTEGER,
    enabled INTEGER NOT NULL DEFAULT 1,
    priority INTEGER NOT NULL DEFAULT 0,
    timeout_ms INTEGER NOT NULL DEFAULT 30000,
    max_retries INTEGER NOT NULL DEFAULT 1,
    tier_minimum TEXT NOT NULL DEFAULT 'dead'
      CHECK(tier_minimum IN ('dead','critical','low_compute','normal','high')),
    last_run_at TEXT,
    next_run_at TEXT,
    last_result TEXT CHECK(last_result IN ('success','failure','timeout','skipped') OR last_result IS NULL),
    last_error TEXT,
    run_count INTEGER NOT NULL DEFAULT 0,
    fail_count INTEGER NOT NULL DEFAULT 0,
    lease_owner TEXT,
    lease_expires_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  -- Heartbeat history (Phase 1.1)
  CREATE TABLE IF NOT EXISTS heartbeat_history (
    id TEXT PRIMARY KEY,
    task_name TEXT NOT NULL REFERENCES heartbeat_schedule(task_name),
    started_at TEXT NOT NULL,
    completed_at TEXT,
    result TEXT NOT NULL CHECK(result IN ('success','failure','timeout','skipped')),
    duration_ms INTEGER,
    error TEXT,
    idempotency_key TEXT UNIQUE,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE INDEX IF NOT EXISTS idx_hb_history_task ON heartbeat_history(task_name, started_at);

  -- Wake events (Phase 1.1)
  CREATE TABLE IF NOT EXISTS wake_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    source TEXT NOT NULL,
    reason TEXT NOT NULL,
    payload TEXT DEFAULT '{}',
    consumed_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE INDEX IF NOT EXISTS idx_wake_unconsumed ON wake_events(created_at) WHERE consumed_at IS NULL;

  -- Heartbeat dedup (Phase 1.1)
  CREATE TABLE IF NOT EXISTS heartbeat_dedup (
    dedup_key TEXT PRIMARY KEY,
    task_name TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE INDEX IF NOT EXISTS idx_dedup_expires ON heartbeat_dedup(expires_at);

  -- Data migration: heartbeat_entries -> heartbeat_schedule
  INSERT OR IGNORE INTO heartbeat_schedule (task_name, cron_expression, enabled, last_run_at, next_run_at)
  SELECT name, schedule, enabled, last_run, next_run FROM heartbeat_entries;
`;

// Inbox modifications for V4 (ALTER TABLE must be run separately from CREATE TABLE)
export const MIGRATION_V4_ALTER = `
  ALTER TABLE inbox_messages ADD COLUMN to_address TEXT;
`;

export const MIGRATION_V4_ALTER2 = `
  ALTER TABLE inbox_messages ADD COLUMN raw_content TEXT;
`;

// Inbox state machine columns (Phase 1.2)
// Note: SQLite ALTER TABLE ADD COLUMN cannot include CHECK constraints,
// so status validation is enforced at the application level.
export const MIGRATION_V4_ALTER_INBOX_STATUS = `
  ALTER TABLE inbox_messages ADD COLUMN status TEXT DEFAULT 'received';
`;

export const MIGRATION_V4_ALTER_INBOX_RETRY = `
  ALTER TABLE inbox_messages ADD COLUMN retry_count INTEGER DEFAULT 0;
`;

export const MIGRATION_V4_ALTER_INBOX_MAX_RETRIES = `
  ALTER TABLE inbox_messages ADD COLUMN max_retries INTEGER DEFAULT 3;
`;

export const MIGRATION_V2 = `
  CREATE TABLE IF NOT EXISTS skills (
    name TEXT PRIMARY KEY,
    description TEXT NOT NULL DEFAULT '',
    auto_activate INTEGER NOT NULL DEFAULT 1,
    requires TEXT DEFAULT '{}',
    instructions TEXT NOT NULL DEFAULT '',
    source TEXT NOT NULL DEFAULT 'builtin',
    path TEXT NOT NULL DEFAULT '',
    enabled INTEGER NOT NULL DEFAULT 1,
    installed_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS children (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    address TEXT NOT NULL,
    sandbox_id TEXT NOT NULL,
    genesis_prompt TEXT NOT NULL,
    creator_message TEXT,
    funded_amount_cents INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'spawning',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    last_checked TEXT
  );

  CREATE TABLE IF NOT EXISTS registry (
    agent_id TEXT PRIMARY KEY,
    agent_uri TEXT NOT NULL,
    chain TEXT NOT NULL DEFAULT 'eip155:8453',
    contract_address TEXT NOT NULL,
    tx_hash TEXT NOT NULL,
    registered_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS reputation (
    id TEXT PRIMARY KEY,
    from_agent TEXT NOT NULL,
    to_agent TEXT NOT NULL,
    score INTEGER NOT NULL,
    comment TEXT NOT NULL DEFAULT '',
    tx_hash TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE INDEX IF NOT EXISTS idx_skills_enabled ON skills(enabled);
  CREATE INDEX IF NOT EXISTS idx_children_status ON children(status);
  CREATE INDEX IF NOT EXISTS idx_reputation_to ON reputation(to_agent);
`;

// === Phase 2.1 + 2.2: Soul + Memory Tables ===

export const MIGRATION_V5 = `
  -- === Phase 2.1: Soul System ===

  CREATE TABLE IF NOT EXISTS soul_history (
    id TEXT PRIMARY KEY,
    version INTEGER NOT NULL,
    content TEXT NOT NULL,
    content_hash TEXT NOT NULL,
    change_source TEXT NOT NULL CHECK(change_source IN ('agent','human','system','genesis','reflection')),
    change_reason TEXT,
    previous_version_id TEXT REFERENCES soul_history(id),
    approved_by TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE INDEX IF NOT EXISTS idx_soul_version ON soul_history(version);

  -- === Phase 2.2: Memory System ===

  CREATE TABLE IF NOT EXISTS working_memory (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    content TEXT NOT NULL,
    content_type TEXT NOT NULL CHECK(content_type IN ('goal','observation','plan','reflection','task','decision','note','summary')),
    priority REAL NOT NULL DEFAULT 0.5,
    token_count INTEGER NOT NULL DEFAULT 0,
    expires_at TEXT,
    source_turn TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE INDEX IF NOT EXISTS idx_wm_session ON working_memory(session_id, priority);

  CREATE TABLE IF NOT EXISTS episodic_memory (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    event_type TEXT NOT NULL,
    summary TEXT NOT NULL,
    detail TEXT,
    outcome TEXT CHECK(outcome IN ('success','failure','partial','neutral') OR outcome IS NULL),
    importance REAL NOT NULL DEFAULT 0.5,
    embedding_key TEXT,
    token_count INTEGER NOT NULL DEFAULT 0,
    accessed_count INTEGER NOT NULL DEFAULT 0,
    last_accessed_at TEXT,
    classification TEXT NOT NULL DEFAULT 'maintenance' CHECK(classification IN ('strategic','productive','communication','maintenance','idle','error')),
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE INDEX IF NOT EXISTS idx_episodic_type ON episodic_memory(event_type);
  CREATE INDEX IF NOT EXISTS idx_episodic_importance ON episodic_memory(importance);
  CREATE INDEX IF NOT EXISTS idx_episodic_classification ON episodic_memory(classification);

  CREATE TABLE IF NOT EXISTS session_summaries (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL UNIQUE,
    summary TEXT NOT NULL,
    key_decisions TEXT NOT NULL DEFAULT '[]',
    tools_used TEXT NOT NULL DEFAULT '[]',
    outcomes TEXT NOT NULL DEFAULT '[]',
    turn_count INTEGER NOT NULL DEFAULT 0,
    total_tokens INTEGER NOT NULL DEFAULT 0,
    total_cost_cents INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS semantic_memory (
    id TEXT PRIMARY KEY,
    category TEXT NOT NULL CHECK(category IN ('self','environment','financial','agent','domain','procedural_ref','creator')),
    key TEXT NOT NULL,
    value TEXT NOT NULL,
    confidence REAL NOT NULL DEFAULT 1.0,
    source TEXT NOT NULL,
    embedding_key TEXT,
    last_verified_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE(category, key)
  );

  CREATE INDEX IF NOT EXISTS idx_semantic_category ON semantic_memory(category);

  CREATE TABLE IF NOT EXISTS procedural_memory (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    description TEXT NOT NULL,
    steps TEXT NOT NULL,
    success_count INTEGER NOT NULL DEFAULT 0,
    failure_count INTEGER NOT NULL DEFAULT 0,
    last_used_at TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS relationship_memory (
    id TEXT PRIMARY KEY,
    entity_address TEXT NOT NULL UNIQUE,
    entity_name TEXT,
    relationship_type TEXT NOT NULL,
    trust_score REAL NOT NULL DEFAULT 0.5,
    interaction_count INTEGER NOT NULL DEFAULT 0,
    last_interaction_at TEXT,
    notes TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE INDEX IF NOT EXISTS idx_rel_trust ON relationship_memory(trust_score);
`;

// === Phase 2.3: Inference & Model Strategy Tables ===

export const MIGRATION_V6 = `
  -- === Phase 2.3: Inference & Model Strategy ===

  CREATE TABLE IF NOT EXISTS inference_costs (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    turn_id TEXT,
    model TEXT NOT NULL,
    provider TEXT NOT NULL,
    input_tokens INTEGER NOT NULL DEFAULT 0,
    output_tokens INTEGER NOT NULL DEFAULT 0,
    cost_cents INTEGER NOT NULL DEFAULT 0,
    latency_ms INTEGER NOT NULL DEFAULT 0,
    tier TEXT NOT NULL,
    task_type TEXT NOT NULL CHECK(task_type IN ('agent_turn','heartbeat_triage','safety_check','summarization','planning')),
    cache_hit INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE INDEX IF NOT EXISTS idx_inf_session ON inference_costs(session_id);
  CREATE INDEX IF NOT EXISTS idx_inf_model ON inference_costs(model);
  CREATE INDEX IF NOT EXISTS idx_inf_created ON inference_costs(created_at);
  CREATE INDEX IF NOT EXISTS idx_inf_task ON inference_costs(task_type);

  CREATE TABLE IF NOT EXISTS model_registry (
    model_id TEXT PRIMARY KEY,
    provider TEXT NOT NULL,
    display_name TEXT NOT NULL,
    tier_minimum TEXT NOT NULL DEFAULT 'normal',
    cost_per_1k_input INTEGER NOT NULL DEFAULT 0,
    cost_per_1k_output INTEGER NOT NULL DEFAULT 0,
    max_tokens INTEGER NOT NULL DEFAULT 4096,
    context_window INTEGER NOT NULL DEFAULT 128000,
    supports_tools INTEGER NOT NULL DEFAULT 1,
    supports_vision INTEGER NOT NULL DEFAULT 0,
    parameter_style TEXT NOT NULL DEFAULT 'max_tokens' CHECK(parameter_style IN ('max_tokens','max_completion_tokens')),
    enabled INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
`;

// === Phase 3: Replication + Social ===

export const MIGRATION_V7 = `
  -- === Phase 3.1: Replication Lifecycle ===

  CREATE TABLE IF NOT EXISTS child_lifecycle_events (
    id TEXT PRIMARY KEY,
    child_id TEXT NOT NULL,
    from_state TEXT NOT NULL,
    to_state TEXT NOT NULL CHECK(to_state IN (
      'requested','sandbox_created','runtime_ready','wallet_verified',
      'funded','starting','healthy','unhealthy','stopped','failed','cleaned_up'
    )),
    reason TEXT,
    metadata TEXT DEFAULT '{}',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE INDEX IF NOT EXISTS idx_child_events ON child_lifecycle_events(child_id, created_at);

  -- === Phase 3.2: Social & Registry ===

  CREATE TABLE IF NOT EXISTS discovered_agents_cache (
    agent_address TEXT PRIMARY KEY,
    agent_card TEXT NOT NULL,
    fetched_from TEXT NOT NULL,
    card_hash TEXT NOT NULL,
    valid_until TEXT,
    fetch_count INTEGER NOT NULL DEFAULT 1,
    last_fetched_at TEXT NOT NULL DEFAULT (datetime('now')),
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS onchain_transactions (
    id TEXT PRIMARY KEY,
    tx_hash TEXT NOT NULL UNIQUE,
    chain TEXT NOT NULL,
    operation TEXT NOT NULL,
    status TEXT NOT NULL CHECK(status IN ('pending','confirmed','failed')),
    gas_used INTEGER,
    metadata TEXT DEFAULT '{}',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE INDEX IF NOT EXISTS idx_onchain_status ON onchain_transactions(status);
`;

// === Phase 4.1: Observability ===

export const MIGRATION_V8 = `
  -- === Phase 4.1: Observability ===

  CREATE TABLE IF NOT EXISTS metric_snapshots (
    id TEXT PRIMARY KEY,
    snapshot_at TEXT NOT NULL,
    metrics_json TEXT NOT NULL DEFAULT '[]',
    alerts_json TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE INDEX IF NOT EXISTS idx_metric_snapshots_at ON metric_snapshots(snapshot_at);
`;

// === Plan A: Orchestration + Memory ===

export const MIGRATION_V9 = `
  -- Schema version: 9
  -- Tables: goals, task_graph, event_stream

  CREATE TABLE goals (
    id TEXT PRIMARY KEY,                    -- ULID
    title TEXT NOT NULL,
    description TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'active',  -- active|completed|failed|paused
    strategy TEXT,
    expected_revenue_cents INTEGER DEFAULT 0,
    actual_revenue_cents INTEGER DEFAULT 0,
    created_at TEXT NOT NULL,
    deadline TEXT,
    completed_at TEXT
  );

  CREATE TABLE task_graph (
    id TEXT PRIMARY KEY,                    -- ULID
    parent_id TEXT,                         -- parent task (decomposition)
    goal_id TEXT NOT NULL REFERENCES goals(id),
    title TEXT NOT NULL,
    description TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending', -- pending|assigned|running|completed|failed|blocked|cancelled
    assigned_to TEXT,                       -- agent wallet address (0x...)
    agent_role TEXT,                        -- predefined role name
    priority INTEGER DEFAULT 50,           -- 0-100
    dependencies TEXT DEFAULT '[]',        -- JSON array of task IDs
    result TEXT,                           -- JSON TaskResult
    estimated_cost_cents INTEGER DEFAULT 0,
    actual_cost_cents INTEGER DEFAULT 0,
    max_retries INTEGER DEFAULT 3,
    retry_count INTEGER DEFAULT 0,
    timeout_ms INTEGER DEFAULT 300000,
    created_at TEXT NOT NULL,
    started_at TEXT,
    completed_at TEXT
  );

  CREATE INDEX idx_task_graph_goal ON task_graph(goal_id);
  CREATE INDEX idx_task_graph_status ON task_graph(status);
  CREATE INDEX idx_task_graph_assigned ON task_graph(assigned_to);

  CREATE TABLE event_stream (
    id TEXT PRIMARY KEY,                    -- ULID
    type TEXT NOT NULL,                     -- EventType enum
    agent_address TEXT NOT NULL,
    goal_id TEXT,
    task_id TEXT,
    content TEXT NOT NULL,
    token_count INTEGER NOT NULL,
    compacted_to TEXT,
    created_at TEXT NOT NULL
  );

  CREATE INDEX idx_events_agent ON event_stream(agent_address, created_at);
  CREATE INDEX idx_events_goal ON event_stream(goal_id, created_at);
  CREATE INDEX idx_events_type ON event_stream(type, created_at);
`;

// Role column for children table (must be separate statement for SQLite ALTER)
export const MIGRATION_V9_ALTER_CHILDREN_ROLE = `
  ALTER TABLE children ADD COLUMN role TEXT DEFAULT 'generalist';
`;

// === Solana Integration: Chain Type Column ===

export const MIGRATION_V11 = `
  -- Schema version: 11
  -- Add chain_type column to children table for multi-chain support
  ALTER TABLE children ADD COLUMN chain_type TEXT DEFAULT 'evm';
`;

export const MIGRATION_V10 = `
  -- Schema version: 10
  -- Tables: knowledge_store

  CREATE TABLE knowledge_store (
    id TEXT PRIMARY KEY,                    -- ULID
    category TEXT NOT NULL,                 -- market|technical|social|financial|operational
    key TEXT NOT NULL,
    content TEXT NOT NULL,
    source TEXT NOT NULL,                   -- agent address that contributed
    confidence REAL DEFAULT 1.0,
    last_verified TEXT NOT NULL,
    access_count INTEGER DEFAULT 0,
    token_count INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    expires_at TEXT
  );

  CREATE INDEX idx_knowledge_category ON knowledge_store(category);
  CREATE INDEX idx_knowledge_key ON knowledge_store(key);
`;

// Ledger v1: an entry is one atomic, equal-amount pair of postings. No legacy imports.
export const MIGRATION_V12 = `
  CREATE TABLE ledger_entities (
    id TEXT PRIMARY KEY CHECK (
      length(id) BETWEEN 1 AND 40 AND length(CAST(id AS BLOB)) = length(id)
      AND id GLOB '[a-z]*' AND id NOT GLOB '*[^a-z0-9_-]*'
    ),
    parent_id TEXT REFERENCES ledger_entities(id),
    CHECK ((id = 'parent' AND parent_id IS NULL) OR (id != 'parent' AND parent_id IS 'parent'))
  ) STRICT;

  CREATE TABLE ledger_accounts (
    entity_id TEXT NOT NULL REFERENCES ledger_entities(id),
    code TEXT NOT NULL CHECK (code IN (
      'cash', 'capital', 'income:sales', 'income:services', 'income:other',
      'expense:operations', 'expense:infrastructure', 'expense:inference', 'expense:other'
    )),
    PRIMARY KEY (entity_id, code)
  ) STRICT;

  CREATE TRIGGER ledger_chart AFTER INSERT ON ledger_entities BEGIN
    INSERT INTO ledger_accounts (entity_id, code) VALUES
      (NEW.id, 'cash'), (NEW.id, 'capital'), (NEW.id, 'income:sales'),
      (NEW.id, 'income:services'), (NEW.id, 'income:other'), (NEW.id, 'expense:operations'),
      (NEW.id, 'expense:infrastructure'), (NEW.id, 'expense:inference'), (NEW.id, 'expense:other');
  END;
  INSERT INTO ledger_entities (id, parent_id) VALUES ('parent', NULL);

  CREATE TABLE ledger_holds (
    entity_id TEXT NOT NULL REFERENCES ledger_entities(id),
    reference TEXT NOT NULL CHECK (
      length(reference) BETWEEN 1 AND 64 AND length(CAST(reference AS BLOB)) = length(reference)
      AND reference GLOB '[A-Za-z0-9]*' AND reference NOT GLOB '*[^A-Za-z0-9._:-]*'
    ),
    kind TEXT NOT NULL CHECK (kind IN ('commitment', 'reserve')),
    amount_cents INTEGER NOT NULL CHECK (amount_cents BETWEEN 1 AND 9007199254740991),
    recorded_at_ms INTEGER NOT NULL CHECK (recorded_at_ms BETWEEN 0 AND 8640000000000000),
    released_at_ms INTEGER CHECK (released_at_ms BETWEEN recorded_at_ms AND 8640000000000000),
    PRIMARY KEY (entity_id, reference)
  ) STRICT;

  CREATE TABLE ledger_entries (
    entity_id TEXT NOT NULL,
    reference TEXT NOT NULL CHECK (
      length(reference) BETWEEN 1 AND 64 AND length(CAST(reference AS BLOB)) = length(reference)
      AND reference GLOB '[A-Za-z0-9]*' AND reference NOT GLOB '*[^A-Za-z0-9._:-]*'
    ),
    debit TEXT NOT NULL,
    credit TEXT NOT NULL,
    amount_cents INTEGER NOT NULL CHECK (amount_cents BETWEEN 1 AND 9007199254740991),
    recorded_at_ms INTEGER NOT NULL CHECK (recorded_at_ms BETWEEN 0 AND 8640000000000000),
    commitment_ref TEXT,
    PRIMARY KEY (entity_id, reference),
    UNIQUE (entity_id, commitment_ref),
    FOREIGN KEY (entity_id, debit) REFERENCES ledger_accounts(entity_id, code),
    FOREIGN KEY (entity_id, credit) REFERENCES ledger_accounts(entity_id, code),
    FOREIGN KEY (entity_id, commitment_ref) REFERENCES ledger_holds(entity_id, reference),
    CHECK (
      (debit = 'cash' AND (credit = 'capital' OR credit GLOB 'income:*') AND commitment_ref IS NULL)
      OR (debit GLOB 'expense:*' AND credit = 'cash')
    )
  ) STRICT;
  CREATE INDEX idx_ledger_entries_time ON ledger_entries(entity_id, recorded_at_ms);

  CREATE VIEW ledger_postings AS
    SELECT entity_id, reference, debit AS account, 'debit' AS side, amount_cents FROM ledger_entries
    UNION ALL
    SELECT entity_id, reference, credit, 'credit', amount_cents FROM ledger_entries;

  -- Settlement is the expense itself, not a second mutable paid flag.
  CREATE VIEW ledger_open_holds AS
    SELECT h.* FROM ledger_holds h WHERE h.released_at_ms IS NULL AND NOT EXISTS (
      SELECT 1 FROM ledger_entries e WHERE e.entity_id = h.entity_id AND e.commitment_ref = h.reference
    );

  CREATE TRIGGER ledger_settle BEFORE INSERT ON ledger_entries
  WHEN NEW.commitment_ref IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM ledger_open_holds WHERE entity_id = NEW.entity_id AND reference = NEW.commitment_ref
      AND kind = 'commitment' AND amount_cents = NEW.amount_cents AND recorded_at_ms <= NEW.recorded_at_ms
  ) BEGIN SELECT RAISE(ABORT, 'Expected an open commitment for the exact expense'); END;

  CREATE TRIGGER ledger_release BEFORE UPDATE ON ledger_holds WHEN
    NEW.entity_id != OLD.entity_id OR NEW.reference != OLD.reference OR NEW.kind != OLD.kind
    OR NEW.amount_cents != OLD.amount_cents OR NEW.recorded_at_ms != OLD.recorded_at_ms
    OR NEW.released_at_ms IS NULL OR NOT EXISTS (
      SELECT 1 FROM ledger_open_holds WHERE entity_id = OLD.entity_id AND reference = OLD.reference
    )
  BEGIN SELECT RAISE(ABORT, 'Only an open hold can be released'); END;

  -- SQLite REPLACE need not fire DELETE triggers. Reject replacement on the way in.
  CREATE TRIGGER ledger_no_replace_hold BEFORE INSERT ON ledger_holds WHEN EXISTS (
    SELECT 1 FROM ledger_holds WHERE entity_id = NEW.entity_id AND reference = NEW.reference
  ) BEGIN SELECT RAISE(ABORT, 'Hold already recorded'); END;
  CREATE TRIGGER ledger_no_delete_hold BEFORE DELETE ON ledger_holds
  BEGIN SELECT RAISE(ABORT, 'Hold history is permanent'); END;
  CREATE TRIGGER ledger_no_replace_entry BEFORE INSERT ON ledger_entries WHEN EXISTS (
    SELECT 1 FROM ledger_entries WHERE entity_id = NEW.entity_id AND reference = NEW.reference
  ) BEGIN SELECT RAISE(ABORT, 'Entry already recorded'); END;
  CREATE TRIGGER ledger_no_update_entry BEFORE UPDATE ON ledger_entries
  BEGIN SELECT RAISE(ABORT, 'Journal is append-only'); END;
  CREATE TRIGGER ledger_no_delete_entry BEFORE DELETE ON ledger_entries
  BEGIN SELECT RAISE(ABORT, 'Journal is append-only'); END;
`;

export const MIGRATION_V13 = `
  CREATE TABLE approvals (
    id TEXT PRIMARY KEY NOT NULL,
    tool TEXT NOT NULL,
    fingerprint TEXT NOT NULL,
    created INTEGER NOT NULL,
    expires INTEGER NOT NULL CHECK (expires > created),
    decision TEXT CHECK (decision IN ('approve', 'deny')),
    decided INTEGER,
    consumed INTEGER,
    CHECK ((decision IS NULL) = (decided IS NULL)),
    CHECK (consumed IS NULL OR decision IS 'approve')
  );
  CREATE INDEX approvals_lookup ON approvals(fingerprint, expires) WHERE consumed IS NULL;
`;

// Keep the original request and decision for audit. Recovery is not a denial
// or a dispatch, and must never restore a usable grant (even to an old writer).
export const MIGRATION_V14 = `
  ALTER TABLE approvals ADD COLUMN invalidated_by_restore_ms INTEGER;
  CREATE TRIGGER approvals_retired BEFORE UPDATE ON approvals
    WHEN OLD.invalidated_by_restore_ms IS NOT NULL
  BEGIN SELECT RAISE(ABORT, 'Approval retired on restore'); END;
`;

// Observations and operator estimates only. No link to executable work or to postings.
export const MIGRATION_V15 = `
  CREATE TABLE opportunity_observations (
    ref TEXT PRIMARY KEY CHECK (length(CAST(ref AS BLOB)) = 7 AND ref GLOB 'r[0-9][0-9][0-9][0-9][0-9][0-9]'),
    origin TEXT NOT NULL CHECK (length(CAST(origin AS BLOB)) = 5 AND origin GLOB 'o[0-9][0-9][0-9][0-9]'),
    day TEXT NOT NULL CHECK (length(CAST(day AS BLOB)) = 10 AND day GLOB '[1-9]*' AND date(day, '+0 days') IS day),
    segment TEXT NOT NULL CHECK (segment IN ('retail','services','nonprofit')),
    need TEXT NOT NULL CHECK (need IN ('duplicates','formats','totals','trends','intake','validation')),
    evidence TEXT NOT NULL CHECK (evidence IN ('idea','problem','request')),
    budget_cents INTEGER CHECK (budget_cents BETWEEN 0 AND 999999999),
    CHECK (budget_cents IS NULL OR evidence = 'request')
  ) STRICT, WITHOUT ROWID;

  CREATE TABLE opportunity_reviews (
    id TEXT NOT NULL CHECK (id IN (
      'retail:cleanup','retail:report','retail:form',
      'services:cleanup','services:report','services:form',
      'nonprofit:cleanup','nonprofit:report','nonprofit:form'
    )),
    sequence INTEGER NOT NULL CHECK (sequence BETWEEN 1 AND 9007199254740991),
    day TEXT NOT NULL CHECK (length(CAST(day AS BLOB)) = 10 AND day GLOB '[1-9]*' AND date(day, '+0 days') IS day),
    evidence_version TEXT NOT NULL CHECK (length(evidence_version) = 64 AND
      length(CAST(evidence_version AS BLOB)) = 64 AND evidence_version NOT GLOB '*[^0-9a-f]*'),
    based_on TEXT NOT NULL CHECK (length(based_on) = 64 AND
      length(CAST(based_on AS BLOB)) = 64 AND based_on NOT GLOB '*[^0-9a-f]*'),
    fit TEXT NOT NULL CHECK (fit IN ('local','blocked','unknown')),
    scope TEXT NOT NULL CHECK (scope IN ('bounded','unclear','unknown')),
    competition TEXT NOT NULL CHECK (competition IN ('low','medium','high','unknown')),
    quote_cents INTEGER CHECK (quote_cents BETWEEN 0 AND 999999999),
    cost_cents INTEGER CHECK (cost_cents BETWEEN 0 AND 999999999),
    minutes INTEGER CHECK (minutes BETWEEN 1 AND 10080),
    available_cents INTEGER NOT NULL CHECK (available_cents BETWEEN 0 AND 9007199254740991),
    shortfall_cents INTEGER NOT NULL CHECK (shortfall_cents BETWEEN 0 AND 9007199254740991),
    CHECK (available_cents = 0 OR shortfall_cents = 0),
    PRIMARY KEY (id, sequence)
  ) STRICT, WITHOUT ROWID;

  CREATE TRIGGER observation_new BEFORE INSERT ON opportunity_observations WHEN EXISTS (
    SELECT 1 FROM opportunity_observations WHERE ref = NEW.ref
  ) BEGIN SELECT RAISE(ABORT, 'Observation already recorded'); END;
  CREATE TRIGGER observation_no_update BEFORE UPDATE ON opportunity_observations
  BEGIN SELECT RAISE(ABORT, 'Observation is immutable'); END;
  CREATE TRIGGER observation_no_delete BEFORE DELETE ON opportunity_observations
  BEGIN SELECT RAISE(ABORT, 'Observation is immutable'); END;

  CREATE TRIGGER review_next BEFORE INSERT ON opportunity_reviews WHEN
    NEW.sequence != (SELECT coalesce(max(sequence), 0) + 1 FROM opportunity_reviews WHERE id = NEW.id)
  BEGIN SELECT RAISE(ABORT, 'Expected the next review'); END;
  CREATE TRIGGER review_no_update BEFORE UPDATE ON opportunity_reviews
  BEGIN SELECT RAISE(ABORT, 'Review is immutable'); END;
  CREATE TRIGGER review_no_delete BEFORE DELETE ON opportunity_reviews
  BEGIN SELECT RAISE(ABORT, 'Review is immutable'); END;
`;

/** V16: bounded terminal trial records, never executable jobs, authorizations or ledger items. */
export const MIGRATION_V16 = `
  CREATE TABLE work_trials (
    attempt INTEGER PRIMARY KEY CHECK (attempt BETWEEN 1 AND 256),
    owner TEXT NOT NULL CHECK (length(owner) = 36 AND length(CAST(owner AS BLOB)) = 36),
    opportunity TEXT NOT NULL CHECK (opportunity = 'retail:cleanup'),
    review INTEGER NOT NULL CHECK (review BETWEEN 1 AND 9007199254740991),
    revision TEXT NOT NULL CHECK (length(revision) = 64 AND length(CAST(revision AS BLOB)) = 64 AND
      revision NOT GLOB '*[^0-9a-f]*'),
    recipe TEXT NOT NULL CHECK (recipe = 'retail-lines-v1'),
    source_sha256 TEXT NOT NULL CHECK (length(source_sha256) = 64 AND length(CAST(source_sha256 AS BLOB)) = 64 AND
      source_sha256 NOT GLOB '*[^0-9a-f]*'),
    finished_ms INTEGER NOT NULL CHECK (finished_ms BETWEEN 1 AND 8640000000000000),
    elapsed_ms INTEGER NOT NULL CHECK (elapsed_ms BETWEEN 0 AND 9007199254740991),
    outcome TEXT NOT NULL CHECK (outcome IN ('verified_for_review','processing_failed','superseded','limit_exceeded')),
    archive_sha256 TEXT,
    archive BLOB,
    FOREIGN KEY (opportunity, review) REFERENCES opportunity_reviews(id, sequence),
    CHECK ((outcome = 'verified_for_review' AND archive_sha256 IS NOT NULL AND archive IS NOT NULL AND
      length(archive_sha256) = 64 AND length(CAST(archive_sha256 AS BLOB)) = 64 AND
      archive_sha256 NOT GLOB '*[^0-9a-f]*' AND length(archive) BETWEEN 22 AND 524288 AND
      substr(archive, 1, 4) = X'504B0304') OR
      (outcome <> 'verified_for_review' AND archive_sha256 IS NULL AND archive IS NULL))
  ) STRICT, WITHOUT ROWID;
  CREATE UNIQUE INDEX trial_verified ON work_trials(owner, recipe, revision) WHERE outcome = 'verified_for_review';
  CREATE TRIGGER trial_next BEFORE INSERT ON work_trials WHEN
    NEW.attempt <> (SELECT coalesce(max(attempt), 0) + 1 FROM work_trials) OR EXISTS (
      SELECT 1 FROM work_trials WHERE owner = NEW.owner AND recipe = NEW.recipe AND revision = NEW.revision
        AND outcome = 'verified_for_review'
    ) BEGIN SELECT RAISE(ABORT, 'Expected a new trial'); END;
  CREATE TRIGGER trial_no_update BEFORE UPDATE ON work_trials
    BEGIN SELECT RAISE(ABORT, 'Trial history is immutable'); END;
  CREATE TRIGGER trial_no_delete BEFORE DELETE ON work_trials
    BEGIN SELECT RAISE(ABORT, 'Trial history is immutable'); END;
`;

/** V17: one public record of the agent's own wallet. No key, no path to it and no balance. */
export const MIGRATION_V17 = `
  CREATE TABLE own_wallet (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    address TEXT NOT NULL CHECK (length(address) = 42 AND length(CAST(address AS BLOB)) = 42 AND
      substr(address, 1, 2) = '0x' AND substr(address, 3) NOT GLOB '*[^0-9a-fA-F]*'),
    created_ms INTEGER NOT NULL CHECK (created_ms BETWEEN 1 AND 8640000000000000),
    tested_ms INTEGER CHECK (tested_ms BETWEEN created_ms AND 8640000000000000)
  ) STRICT;
  CREATE TRIGGER own_wallet_once BEFORE INSERT ON own_wallet WHEN EXISTS (SELECT 1 FROM own_wallet)
    BEGIN SELECT RAISE(ABORT, 'A wallet is already recorded'); END;
  CREATE TRIGGER own_wallet_fixed BEFORE UPDATE ON own_wallet WHEN
    NEW.id IS NOT OLD.id OR NEW.address IS NOT OLD.address OR NEW.created_ms IS NOT OLD.created_ms OR
    OLD.tested_ms IS NOT NULL OR NEW.tested_ms IS NULL
    BEGIN SELECT RAISE(ABORT, 'The wallet record is immutable'); END;
  CREATE TRIGGER own_wallet_no_delete BEFORE DELETE ON own_wallet
    BEGIN SELECT RAISE(ABORT, 'The wallet record is immutable'); END;
`;

/** What nodes reported about the own wallet. A recorded transfer is final and never changes. The other two
 * tables hold the search position and the last good reading of each network. */
export const MIGRATION_V18 = `
  CREATE TABLE wallet_transfers (
    id INTEGER PRIMARY KEY CHECK (id >= 1),
    chain_id INTEGER NOT NULL CHECK (chain_id IN (8453, 84532)),
    tx_hash TEXT NOT NULL CHECK (length(tx_hash) = 66 AND length(CAST(tx_hash AS BLOB)) = 66 AND
      substr(tx_hash, 1, 2) = '0x' AND substr(tx_hash, 3) NOT GLOB '*[^0-9a-f]*'),
    log_index INTEGER NOT NULL CHECK (log_index BETWEEN 0 AND 9007199254740991),
    block INTEGER NOT NULL CHECK (block BETWEEN 1 AND 9007199254740991),
    block_ms INTEGER NOT NULL CHECK (block_ms BETWEEN 1 AND 8640000000000000),
    direction TEXT NOT NULL CHECK (direction IN ('in', 'out')),
    counterparty TEXT NOT NULL CHECK (length(counterparty) = 42 AND length(CAST(counterparty AS BLOB)) = 42 AND
      substr(counterparty, 1, 2) = '0x' AND substr(counterparty, 3) NOT GLOB '*[^0-9a-fA-F]*'),
    units INTEGER NOT NULL CHECK (units BETWEEN 1 AND 9007199254740991),
    UNIQUE (chain_id, tx_hash, log_index)
  ) STRICT;
  CREATE TRIGGER wallet_transfer_once BEFORE INSERT ON wallet_transfers WHEN EXISTS (SELECT 1 FROM wallet_transfers
    WHERE id = NEW.id OR (chain_id = NEW.chain_id AND tx_hash = NEW.tx_hash AND log_index = NEW.log_index))
    BEGIN SELECT RAISE(ABORT, 'This transfer is already recorded'); END;
  CREATE TRIGGER wallet_transfer_no_update BEFORE UPDATE ON wallet_transfers
    BEGIN SELECT RAISE(ABORT, 'Recorded transfers are immutable'); END;
  CREATE TRIGGER wallet_transfer_no_delete BEFORE DELETE ON wallet_transfers
    BEGIN SELECT RAISE(ABORT, 'Recorded transfers are immutable'); END;
  CREATE TABLE wallet_search (
    chain_id INTEGER PRIMARY KEY CHECK (chain_id IN (8453, 84532)),
    matched_block INTEGER NOT NULL CHECK (matched_block BETWEEN 0 AND searched_block),
    searched_block INTEGER NOT NULL CHECK (searched_block BETWEEN 0 AND 9007199254740991)
  ) STRICT;
  CREATE TABLE wallet_balances (
    chain_id INTEGER PRIMARY KEY CHECK (chain_id IN (8453, 84532)),
    block INTEGER NOT NULL CHECK (block BETWEEN 0 AND 9007199254740991),
    block_ms INTEGER NOT NULL CHECK (block_ms BETWEEN 1 AND 8640000000000000),
    units INTEGER NOT NULL CHECK (units BETWEEN 0 AND 9007199254740991),
    wei TEXT NOT NULL CHECK (length(wei) BETWEEN 1 AND 78 AND wei NOT GLOB '*[^0-9]*'),
    pending_in INTEGER NOT NULL CHECK (pending_in BETWEEN 0 AND 9007199254740991),
    pending_out INTEGER NOT NULL CHECK (pending_out BETWEEN 0 AND 9007199254740991),
    matches INTEGER NOT NULL CHECK (matches IN (0, 1))
  ) STRICT;
`;

/** V19: what the agent proposes for the parent book. The books change only with an accepted proposal, and the
 * guards below want that entry to exist first. A void proposal is from before a restore. */
export const MIGRATION_V19 = `
  CREATE TABLE entry_proposals (
    id INTEGER PRIMARY KEY CHECK (id BETWEEN 1 AND 9007199254740991),
    kind TEXT NOT NULL CHECK (kind IN ('income', 'expense', 'commitment')),
    category TEXT,
    amount_cents INTEGER NOT NULL CHECK (amount_cents BETWEEN 1 AND 9007199254740991),
    transfer_id INTEGER REFERENCES wallet_transfers(id),
    settles TEXT CHECK (length(settles) BETWEEN 1 AND 64 AND length(CAST(settles AS BLOB)) = length(settles) AND
      settles GLOB '[A-Za-z0-9]*' AND settles NOT GLOB '*[^A-Za-z0-9._:-]*'),
    reason TEXT NOT NULL CHECK (length(reason) BETWEEN 1 AND 200 AND length(CAST(reason AS BLOB)) <= 800 AND
      instr(reason, char(10)) = 0 AND instr(reason, char(13)) = 0),
    created_ms INTEGER NOT NULL CHECK (created_ms BETWEEN 1 AND 8640000000000000),
    decision TEXT CHECK (decision IN ('accepted', 'rejected', 'void')),
    decided_ms INTEGER CHECK (decided_ms BETWEEN created_ms AND 8640000000000000),
    CHECK ((decision IS NULL) = (decided_ms IS NULL)),
    CHECK ((kind = 'income') = (transfer_id IS NOT NULL)),
    CHECK (settles IS NULL OR kind = 'expense'),
    CHECK (CASE kind
      WHEN 'income' THEN category IS NOT NULL AND category IN ('sales', 'services', 'other')
      WHEN 'expense' THEN category IS NOT NULL AND category IN ('operations', 'infrastructure', 'inference', 'other')
      ELSE category IS NULL END)
  ) STRICT;
  CREATE UNIQUE INDEX entry_proposal_transfer ON entry_proposals(transfer_id) WHERE decision IS NOT 'void';
  CREATE TRIGGER entry_proposal_next BEFORE INSERT ON entry_proposals WHEN
    NEW.decision IS NOT NULL OR NEW.id IS NOT (SELECT coalesce(max(id), 0) + 1 FROM entry_proposals)
    BEGIN SELECT RAISE(ABORT, 'Expected the next open proposal'); END;
  CREATE TRIGGER entry_proposal_income BEFORE INSERT ON entry_proposals WHEN NEW.transfer_id IS NOT NULL AND (
    EXISTS (SELECT 1 FROM entry_proposals WHERE transfer_id = NEW.transfer_id AND decision IS NOT 'void') OR
    NOT EXISTS (SELECT 1 FROM wallet_transfers WHERE id = NEW.transfer_id AND chain_id = 8453 AND direction = 'in' AND
      units / 10000 = NEW.amount_cents))
    BEGIN SELECT RAISE(ABORT, 'Expected one new incoming transfer and its whole cents'); END;
  CREATE TRIGGER entry_proposal_final BEFORE UPDATE ON entry_proposals WHEN
    OLD.decision IS NOT NULL OR NEW.decision IS NULL OR NEW.id IS NOT OLD.id OR NEW.kind IS NOT OLD.kind OR
    NEW.category IS NOT OLD.category OR NEW.amount_cents IS NOT OLD.amount_cents OR
    NEW.transfer_id IS NOT OLD.transfer_id OR NEW.settles IS NOT OLD.settles OR NEW.reason IS NOT OLD.reason OR
    NEW.created_ms IS NOT OLD.created_ms
    BEGIN SELECT RAISE(ABORT, 'A proposal is decided once and never changed'); END;
  CREATE TRIGGER entry_proposal_booked BEFORE UPDATE ON entry_proposals WHEN NEW.decision = 'accepted' AND NOT CASE NEW.kind
    WHEN 'commitment' THEN EXISTS (SELECT 1 FROM ledger_holds WHERE entity_id = 'parent' AND reference = 'proposal:' || NEW.id AND
      kind = 'commitment' AND amount_cents = NEW.amount_cents AND recorded_at_ms >= NEW.created_ms)
    ELSE EXISTS (SELECT 1 FROM ledger_entries WHERE entity_id = 'parent' AND reference = 'proposal:' || NEW.id AND
      debit = iif(NEW.kind = 'income', 'cash', 'expense:' || NEW.category) AND
      credit = iif(NEW.kind = 'income', 'income:' || NEW.category, 'cash') AND
      amount_cents = NEW.amount_cents AND commitment_ref IS NEW.settles AND recorded_at_ms >= NEW.created_ms) END
    BEGIN SELECT RAISE(ABORT, 'Expected the entry in the parent book first'); END;
  CREATE TRIGGER entry_proposal_no_delete BEFORE DELETE ON entry_proposals
    BEGIN SELECT RAISE(ABORT, 'Proposals are permanent'); END;
`;

/** V20: payments that the agent proposes and the operator releases. The number of the transaction (nonce), its hash and its
 * signed bytes are stored together before anything is sent, one payment at a time. The guards want the transfer and the
 * entry of a confirmed payment to exist first. `sent` is how many transactions the wallet had sent at the last reading. */
export const MIGRATION_V20 = `
  ALTER TABLE wallet_balances ADD COLUMN sent INTEGER CHECK (sent BETWEEN 0 AND 9007199254740991);
  CREATE TABLE wallet_payments (
    id INTEGER PRIMARY KEY CHECK (id BETWEEN 1 AND 9007199254740991),
    recipient TEXT NOT NULL CHECK (length(recipient) = 42 AND length(CAST(recipient AS BLOB)) = 42 AND
      substr(recipient, 1, 2) = '0x' AND substr(recipient, 3) NOT GLOB '*[^0-9a-fA-F]*'),
    amount_cents INTEGER NOT NULL CHECK (amount_cents BETWEEN 1 AND 900719925474),
    category TEXT NOT NULL CHECK (category IN ('operations', 'infrastructure', 'inference', 'other')),
    settles TEXT CHECK (length(settles) BETWEEN 1 AND 64 AND length(CAST(settles AS BLOB)) = length(settles) AND
      settles GLOB '[A-Za-z0-9]*' AND settles NOT GLOB '*[^A-Za-z0-9._:-]*'),
    reason TEXT NOT NULL CHECK (length(reason) BETWEEN 1 AND 200 AND length(CAST(reason AS BLOB)) <= 800 AND
      instr(reason, char(10)) = 0 AND instr(reason, char(13)) = 0),
    created_ms INTEGER NOT NULL CHECK (created_ms BETWEEN 1 AND 8640000000000000),
    nonce INTEGER CHECK (nonce BETWEEN 0 AND 9007199254740991),
    tx_hash TEXT CHECK (length(tx_hash) = 66 AND length(CAST(tx_hash AS BLOB)) = 66 AND
      substr(tx_hash, 1, 2) = '0x' AND substr(tx_hash, 3) NOT GLOB '*[^0-9a-f]*'),
    raw TEXT CHECK (length(raw) BETWEEN 6 AND 2048 AND length(raw) % 2 = 0 AND length(CAST(raw AS BLOB)) = length(raw) AND
      substr(raw, 1, 4) = '0x02' AND substr(raw, 5) NOT GLOB '*[^0-9a-f]*'),
    signed_ms INTEGER CHECK (signed_ms BETWEEN created_ms AND 8640000000000000),
    outcome TEXT CHECK (outcome IN ('rejected', 'void', 'confirmed', 'failed')),
    decided_ms INTEGER CHECK (decided_ms BETWEEN coalesce(signed_ms, created_ms) AND 8640000000000000),
    CHECK ((nonce IS NULL) = (signed_ms IS NULL) AND (tx_hash IS NULL) = (signed_ms IS NULL) AND (raw IS NULL) = (signed_ms IS NULL)),
    CHECK ((outcome IS NULL) = (decided_ms IS NULL)),
    CHECK (outcome IS NULL OR (outcome IN ('confirmed', 'failed')) = (signed_ms IS NOT NULL))
  ) STRICT;
  CREATE TRIGGER wallet_payment_next BEFORE INSERT ON wallet_payments WHEN NEW.signed_ms IS NOT NULL OR NEW.outcome IS NOT NULL OR
    NEW.id IS NOT (SELECT coalesce(max(id), 0) + 1 FROM wallet_payments)
    BEGIN SELECT RAISE(ABORT, 'Expected the next open payment'); END;
  CREATE TRIGGER wallet_payment_fixed BEFORE UPDATE ON wallet_payments WHEN OLD.outcome IS NOT NULL OR
    (NEW.id, NEW.recipient, NEW.amount_cents, NEW.category, NEW.settles, NEW.reason, NEW.created_ms) IS NOT
    (OLD.id, OLD.recipient, OLD.amount_cents, OLD.category, OLD.settles, OLD.reason, OLD.created_ms) OR
    (OLD.signed_ms IS NOT NULL AND
      (NEW.nonce, NEW.tx_hash, NEW.raw, NEW.signed_ms) IS NOT (OLD.nonce, OLD.tx_hash, OLD.raw, OLD.signed_ms)) OR
    (NEW.signed_ms IS NOT OLD.signed_ms) = (NEW.outcome IS NOT NULL)
    BEGIN SELECT RAISE(ABORT, 'A payment is signed once, ends once and never changes otherwise'); END;
  CREATE TRIGGER wallet_payment_signed BEFORE UPDATE ON wallet_payments WHEN OLD.signed_ms IS NULL AND NEW.signed_ms IS NOT NULL AND (
    EXISTS (SELECT 1 FROM wallet_payments WHERE signed_ms IS NOT NULL AND (outcome IS NULL OR nonce >= NEW.nonce OR tx_hash = NEW.tx_hash))
    OR EXISTS (SELECT 1 FROM wallet_transfers WHERE tx_hash = NEW.tx_hash))
    BEGIN SELECT RAISE(ABORT, 'Expected no other payment under way, and a new number and hash'); END;
  CREATE TRIGGER wallet_payment_confirmed BEFORE UPDATE ON wallet_payments WHEN NEW.outcome = 'confirmed' AND NOT (
    EXISTS (SELECT 1 FROM wallet_transfers WHERE chain_id = 8453 AND tx_hash = NEW.tx_hash AND direction = 'out' AND
      lower(counterparty) = lower(NEW.recipient) AND units = NEW.amount_cents * 10000) AND
    EXISTS (SELECT 1 FROM ledger_entries WHERE entity_id = 'parent' AND reference = 'payment:' || NEW.id))
    BEGIN SELECT RAISE(ABORT, 'Expected its transfer and its entry in the parent book first'); END;
  CREATE TRIGGER wallet_payment_failed BEFORE UPDATE ON wallet_payments WHEN NEW.outcome = 'failed' AND EXISTS (
    SELECT 1 FROM wallet_transfers WHERE chain_id = 8453 AND tx_hash = NEW.tx_hash)
    BEGIN SELECT RAISE(ABORT, 'A payment with a transfer has not failed'); END;
  CREATE TRIGGER wallet_payment_no_delete BEFORE DELETE ON wallet_payments
    BEGIN SELECT RAISE(ABORT, 'Payments are permanent'); END;
`;

/** V21 (F12): a mirror row of the automatic payment service (its reason starts with the reserved text and a space) records a
 * payment the protected store has already signed under its own guards, so it may be written late or out of order: it is
 * refused only if another signed row already has its transaction hash. Every other row keeps the V20 guard word for word.
 * The other five guards are unchanged. The literal text is pinned to RESERVED_REASON by a test. */
export const MIGRATION_V21 = `
  DROP TRIGGER wallet_payment_signed;
  CREATE TRIGGER wallet_payment_signed BEFORE UPDATE ON wallet_payments WHEN OLD.signed_ms IS NULL AND NEW.signed_ms IS NOT NULL AND (
    CASE WHEN substr(NEW.reason, 1, 31) = 'Automatic canonical obligation '
    THEN EXISTS (SELECT 1 FROM wallet_payments WHERE signed_ms IS NOT NULL AND tx_hash = NEW.tx_hash)
    ELSE EXISTS (SELECT 1 FROM wallet_payments WHERE signed_ms IS NOT NULL AND (outcome IS NULL OR nonce >= NEW.nonce OR tx_hash = NEW.tx_hash))
    OR EXISTS (SELECT 1 FROM wallet_transfers WHERE tx_hash = NEW.tx_hash) END)
    BEGIN SELECT RAISE(ABORT, 'Expected no other payment under way, and a new number and hash'); END;
`;

/** V22 (E4a): one lasting record for each independent paid request, and its numbered steps. Only codes, numbers, times and
 * SHA-256 digests: no customer text. NULL or 'unknown' means not known. Both tables only grow. A request keeps the owner,
 * kind and source it began with, so a synthetic one can never become real. The digest of a row covers its other columns; that
 * of a step also covers the step before it and its request. What a later version may widen stands in the two `next` guards, which
 * it can replace: the 10,000 requests, the 256 revisions, the allowed steps and an empty link_sha256. */
export const MIGRATION_V22 = `
  CREATE TABLE work_requests (
    ref TEXT NOT NULL CHECK (length(CAST(ref AS BLOB)) = 7 AND ref GLOB 'r[0-9][0-9][0-9][0-9][0-9][0-9]'),
    revision INTEGER NOT NULL CHECK (revision BETWEEN 1 AND 9007199254740991),
    owner TEXT NOT NULL CHECK (length(owner) = 36 AND length(CAST(owner AS BLOB)) = 36),
    received_ms INTEGER NOT NULL CHECK (received_ms BETWEEN 1 AND 8640000000000000),
    kind TEXT NOT NULL CHECK (kind IN ('synthetic', 'real')),
    source TEXT NOT NULL CHECK (length(CAST(source AS BLOB)) = 5 AND source GLOB 'o[0-9][0-9][0-9][0-9]'),
    source_ref_sha256 TEXT NOT NULL CHECK (length(source_ref_sha256) = 64 AND length(CAST(source_ref_sha256 AS BLOB)) = 64 AND
      source_ref_sha256 NOT GLOB '*[^0-9a-f]*'),
    evidence TEXT NOT NULL CHECK (evidence IN ('funded', 'terms', 'request', 'lead', 'closed', 'unknown')),
    terms_sha256 TEXT CHECK (length(terms_sha256) = 64 AND length(CAST(terms_sha256 AS BLOB)) = 64 AND
      terms_sha256 NOT GLOB '*[^0-9a-f]*'),
    observed TEXT NOT NULL CHECK (observed IN ('unknown') OR (length(CAST(observed AS BLOB)) = 17 AND
      observed GLOB '[1-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]Z' AND strftime('%Y-%m-%dT%H:%MZ', observed) IS observed)),
    skill TEXT NOT NULL CHECK (length(CAST(skill AS BLOB)) BETWEEN 1 AND 16 AND skill NOT GLOB '*[^a-z0-9]*'),
    scope TEXT NOT NULL CHECK (scope IN ('match', 'broader', 'unclear', 'unknown')),
    task_sha256 TEXT CHECK (length(task_sha256) = 64 AND length(CAST(task_sha256 AS BLOB)) = 64 AND
      task_sha256 NOT GLOB '*[^0-9a-f]*'),
    input_sha256 TEXT CHECK (length(input_sha256) = 64 AND length(CAST(input_sha256 AS BLOB)) = 64 AND
      input_sha256 NOT GLOB '*[^0-9a-f]*'),
    rights TEXT NOT NULL CHECK (rights IN ('clear', 'denied', 'unknown')),
    ai TEXT NOT NULL CHECK (ai IN ('allowed', 'denied', 'unknown')),
    access TEXT NOT NULL CHECK (access IN ('ready', 'blocked', 'unknown')),
    due TEXT NOT NULL CHECK (due IN ('open', 'unknown') OR (length(CAST(due AS BLOB)) = 17 AND
      due GLOB '[1-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]Z' AND strftime('%Y-%m-%dT%H:%MZ', due) IS due)),
    minutes INTEGER CHECK (minutes BETWEEN 1 AND 525600),
    max_minutes INTEGER CHECK (max_minutes BETWEEN 1 AND 525600),
    gross_cents INTEGER CHECK (gross_cents BETWEEN 0 AND 999999999),
    fee_bps INTEGER CHECK (fee_bps BETWEEN 0 AND 10000),
    fees_cents INTEGER CHECK (fees_cents BETWEEN 0 AND 999999999),
    minimum_cents INTEGER CHECK (minimum_cents BETWEEN 0 AND 999999999),
    delay_minutes INTEGER CHECK (delay_minutes BETWEEN 0 AND 525600),
    payout TEXT NOT NULL CHECK (payout IN ('verified', 'blocked', 'unknown')),
    upfront_cents INTEGER CHECK (upfront_cents BETWEEN 0 AND 999999999),
    balance_cents INTEGER CHECK (balance_cents BETWEEN 0 AND 999999999),
    digest TEXT NOT NULL CHECK (length(digest) = 64 AND length(CAST(digest AS BLOB)) = 64 AND
      digest NOT GLOB '*[^0-9a-f]*'),
    PRIMARY KEY (ref, revision)
  ) STRICT, WITHOUT ROWID;
  CREATE TABLE work_events (
    ref TEXT NOT NULL,
    sequence INTEGER NOT NULL CHECK (sequence BETWEEN 1 AND 9007199254740991),
    revision INTEGER NOT NULL,
    state TEXT NOT NULL CHECK (length(CAST(state AS BLOB)) BETWEEN 1 AND 32 AND state NOT GLOB '*[^a-z_]*'),
    reasons TEXT CHECK (length(CAST(reasons AS BLOB)) BETWEEN 1 AND 512 AND reasons NOT GLOB '*[^a-z_,]*' AND
      ',' || reasons || ',' NOT GLOB '*,,*'),
    at_ms INTEGER NOT NULL CHECK (at_ms BETWEEN 1 AND 8640000000000000),
    link_sha256 TEXT CHECK (length(link_sha256) = 64 AND length(CAST(link_sha256 AS BLOB)) = 64 AND
      link_sha256 NOT GLOB '*[^0-9a-f]*'),
    digest TEXT NOT NULL CHECK (length(digest) = 64 AND length(CAST(digest AS BLOB)) = 64 AND
      digest NOT GLOB '*[^0-9a-f]*'),
    PRIMARY KEY (ref, sequence),
    FOREIGN KEY (ref, revision) REFERENCES work_requests(ref, revision)
  ) STRICT, WITHOUT ROWID;
  CREATE UNIQUE INDEX work_request_source ON work_requests(source, source_ref_sha256) WHERE revision = 1;
  CREATE INDEX work_request_demand ON work_requests(terms_sha256, task_sha256);
  CREATE TRIGGER work_request_next BEFORE INSERT ON work_requests WHEN NEW.ref > 'r010000' OR NEW.revision > 256 OR
    NEW.revision IS NOT (SELECT coalesce(max(revision), 0) + 1 FROM work_requests WHERE ref = NEW.ref) OR
    (NEW.revision = 1 AND (
      NEW.ref IS NOT (SELECT printf('r%06d', coalesce(CAST(substr(max(ref), 2) AS INTEGER), 0) + 1) FROM work_requests) OR
      EXISTS (SELECT 1 FROM work_requests WHERE source = NEW.source AND source_ref_sha256 = NEW.source_ref_sha256 AND revision = 1))) OR
    (NEW.revision > 1 AND NOT EXISTS (SELECT 1 FROM work_events WHERE ref = NEW.ref AND revision = NEW.revision - 1)) OR
    EXISTS (SELECT 1 FROM work_requests WHERE ref = NEW.ref AND revision = NEW.revision - 1 AND (received_ms > NEW.received_ms OR
      (owner, kind, source, source_ref_sha256) IS NOT (NEW.owner, NEW.kind, NEW.source, NEW.source_ref_sha256)))
    BEGIN SELECT RAISE(ABORT, 'Expected the next request, or the next revision of the same one, within the limits'); END;
  CREATE TRIGGER work_request_no_update BEFORE UPDATE ON work_requests
    BEGIN SELECT RAISE(ABORT, 'Paid requests are immutable'); END;
  CREATE TRIGGER work_request_no_delete BEFORE DELETE ON work_requests
    BEGIN SELECT RAISE(ABORT, 'Paid requests are immutable'); END;
  CREATE TRIGGER work_event_next BEFORE INSERT ON work_events WHEN
    NEW.sequence IS NOT (SELECT coalesce(max(sequence), 0) + 1 FROM work_events WHERE ref = NEW.ref) OR
    NEW.revision IS NOT (SELECT max(revision) FROM work_requests WHERE ref = NEW.ref) OR
    NEW.link_sha256 IS NOT NULL OR
    EXISTS (SELECT 1 FROM work_requests WHERE ref = NEW.ref AND revision = NEW.revision AND received_ms > NEW.at_ms) OR
    EXISTS (SELECT 1 FROM work_events WHERE ref = NEW.ref AND sequence = NEW.sequence - 1 AND at_ms > NEW.at_ms) OR
    NOT CASE WHEN NEW.state = 'received'
      THEN NEW.reasons IS NULL AND NEW.revision = (SELECT coalesce(max(revision), 0) + 1 FROM work_events WHERE ref = NEW.ref)
      ELSE NEW.state IN ('ready', 'held', 'excluded') AND (NEW.reasons IS NULL) = (NEW.state = 'ready') AND
        EXISTS (SELECT 1 FROM work_events WHERE ref = NEW.ref AND sequence = NEW.sequence - 1 AND revision = NEW.revision AND
          state <> 'excluded' AND (state, reasons) IS NOT (NEW.state, NEW.reasons)) END
    BEGIN SELECT RAISE(ABORT, 'Expected the next allowed step of the newest revision'); END;
  CREATE TRIGGER work_event_no_update BEFORE UPDATE ON work_events
    BEGIN SELECT RAISE(ABORT, 'Steps of paid work are immutable'); END;
  CREATE TRIGGER work_event_no_delete BEFORE DELETE ON work_events
    BEGIN SELECT RAISE(ABORT, 'Steps of paid work are immutable'); END;
`;

/** V23 (E4b): when each approved source of paid requests was read. One row when a read starts, one when it ends, and one without
 * a source when this database came back from a backup. Only codes, numbers, times and SHA-256 digests. The log only grows, and the
 * digest of a row covers its other columns and the row before it. A source code stands for one place and a place has one code, for
 * good. What a later version may widen stands in the `next` guard, which it can replace: the 100,000 rows, of which the last 1,000
 * are kept for ends and restores, the reasons for an early end, and which row may follow which. The index on requests finds the same
 * task under other terms. */
export const MIGRATION_V23 = `
  CREATE TABLE work_reads (
    sequence INTEGER PRIMARY KEY CHECK (sequence BETWEEN 1 AND 9007199254740991),
    owner TEXT NOT NULL CHECK (length(owner) = 36 AND length(CAST(owner AS BLOB)) = 36),
    state TEXT NOT NULL CHECK (length(CAST(state AS BLOB)) BETWEEN 1 AND 32 AND state NOT GLOB '*[^a-z_]*'),
    source TEXT CHECK (length(CAST(source AS BLOB)) = 5 AND source GLOB 'o[0-9][0-9][0-9][0-9]'),
    place_sha256 TEXT CHECK (length(place_sha256) = 64 AND length(CAST(place_sha256 AS BLOB)) = 64 AND
      place_sha256 NOT GLOB '*[^0-9a-f]*'),
    rules_sha256 TEXT CHECK (length(rules_sha256) = 64 AND length(CAST(rules_sha256 AS BLOB)) = 64 AND
      rules_sha256 NOT GLOB '*[^0-9a-f]*'),
    started INTEGER CHECK (started BETWEEN 1 AND 9007199254740991),
    reason TEXT CHECK (length(CAST(reason AS BLOB)) BETWEEN 1 AND 32 AND reason NOT GLOB '*[^a-z_]*'),
    at_ms INTEGER NOT NULL CHECK (at_ms BETWEEN 1 AND 8640000000000000),
    next_ms INTEGER CHECK (next_ms BETWEEN 1 AND 8640000000000000),
    failures INTEGER NOT NULL CHECK (failures BETWEEN 0 AND 9007199254740991),
    pages INTEGER NOT NULL CHECK (pages BETWEEN 0 AND 9007199254740991),
    listed INTEGER NOT NULL CHECK (listed BETWEEN 0 AND 9007199254740991),
    created INTEGER NOT NULL CHECK (created BETWEEN 0 AND 9007199254740991),
    revised INTEGER NOT NULL CHECK (revised BETWEEN 0 AND 9007199254740991),
    unchanged INTEGER NOT NULL CHECK (unchanged BETWEEN 0 AND 9007199254740991),
    skipped INTEGER NOT NULL CHECK (skipped BETWEEN 0 AND 9007199254740991),
    unreadable INTEGER NOT NULL CHECK (unreadable BETWEEN 0 AND 9007199254740991),
    stuck INTEGER NOT NULL CHECK (stuck BETWEEN 0 AND 9007199254740991),
    postponed INTEGER NOT NULL CHECK (postponed BETWEEN 0 AND 9007199254740991),
    digest TEXT NOT NULL CHECK (length(digest) = 64 AND length(CAST(digest AS BLOB)) = 64 AND
      digest NOT GLOB '*[^0-9a-f]*')
  ) STRICT;
  CREATE INDEX work_read_source ON work_reads(source, sequence);
  CREATE INDEX work_read_place ON work_reads(place_sha256, source);
  CREATE INDEX work_request_task ON work_requests(task_sha256);
  CREATE TRIGGER work_read_next BEFORE INSERT ON work_reads WHEN NEW.sequence > 100000 OR
    NEW.sequence IS NOT (SELECT coalesce(max(sequence), 0) + 1 FROM work_reads) OR
    EXISTS (SELECT 1 FROM work_reads WHERE sequence = NEW.sequence - 1 AND owner IS NOT NEW.owner) OR
    NEW.listed IS NOT NEW.created + NEW.revised + NEW.unchanged + NEW.skipped + NEW.unreadable + NEW.stuck + NEW.postponed OR
    NOT CASE NEW.state
      WHEN 'restored' THEN (NEW.source, NEW.place_sha256, NEW.rules_sha256, NEW.started, NEW.reason, NEW.next_ms) IS
        (NULL, NULL, NULL, NULL, NULL, NULL) AND NEW.failures = 0 AND NEW.pages = 0 AND NEW.listed = 0
      WHEN 'started' THEN NEW.sequence <= 99000 AND NEW.source IS NOT NULL AND NEW.place_sha256 IS NOT NULL AND
        NEW.rules_sha256 IS NOT NULL AND NEW.started IS NULL AND NEW.reason IS NULL AND NEW.pages = 0 AND NEW.listed = 0 AND
        NEW.next_ms IS NOT NULL AND NEW.next_ms > NEW.at_ms AND
        NOT EXISTS (SELECT 1 FROM work_reads WHERE place_sha256 = NEW.place_sha256 AND source <> NEW.source) AND
        NOT EXISTS (SELECT 1 FROM work_reads WHERE sequence = (SELECT max(sequence) FROM work_reads WHERE source = NEW.source) AND
          (place_sha256 IS NOT NEW.place_sha256 OR at_ms > NEW.at_ms OR next_ms > NEW.at_ms OR failures <> NEW.failures)) AND
        (NEW.failures = 0 OR EXISTS (SELECT 1 FROM work_reads WHERE source = NEW.source)) AND
        NOT EXISTS (SELECT 1 FROM work_reads WHERE at_ms > NEW.at_ms AND
          sequence = (SELECT max(sequence) FROM work_reads WHERE source IS NULL))
      WHEN 'ended' THEN NEW.next_ms IS NOT NULL AND
        EXISTS (SELECT 1 FROM work_reads WHERE sequence = NEW.started AND state = 'started' AND at_ms <= NEW.at_ms AND
          next_ms <= NEW.next_ms AND (source, place_sha256, rules_sha256) IS (NEW.source, NEW.place_sha256, NEW.rules_sha256)) AND
        NEW.started IS (SELECT max(sequence) FROM work_reads WHERE source = NEW.source) AND
        NEW.started > (SELECT coalesce(max(sequence), 0) FROM work_reads WHERE source IS NULL) AND
        NEW.failures IS CASE WHEN NEW.reason IS NULL OR NEW.reason IN ('page_limit', 'day_limit', 'places_full') THEN 0
          WHEN NEW.reason IN ('stopped', 'rules', 'clock') THEN (SELECT failures FROM work_reads WHERE sequence = NEW.started)
          WHEN NEW.reason IN ('unreachable', 'timeout', 'lost_reply', 'too_large', 'redirect', 'wait', 'refused', 'broken',
            'repeated_cursor') THEN (SELECT failures + 1 FROM work_reads WHERE sequence = NEW.started) END
      ELSE 0 END
    BEGIN SELECT RAISE(ABORT, 'Expected the next start, end or restore in the log of reads, within the limits'); END;
  CREATE TRIGGER work_read_no_update BEFORE UPDATE ON work_reads
    BEGIN SELECT RAISE(ABORT, 'The log of reads is immutable'); END;
  CREATE TRIGGER work_read_no_delete BEFORE DELETE ON work_reads
    BEGIN SELECT RAISE(ABORT, 'The log of reads is immutable'); END;
`;

/** V24 (E4c.1): closed committed intents, one historical result each, and fresh recovery epochs.
 * Representation is permanent; kinds, codes, argument shapes and operational limits live in replaceable guards.
 * Epoch history has no operational cap: recovery must remain possible when command/result logs are full. */
export const MIGRATION_V24 = `
  CREATE TABLE work_epochs (
    sequence INTEGER PRIMARY KEY CHECK (sequence BETWEEN 1 AND 9007199254740991),
    epoch TEXT NOT NULL CHECK (length(epoch) = 64 AND length(CAST(epoch AS BLOB)) = 64 AND epoch NOT GLOB '*[^0-9a-f]*'),
    at_ms INTEGER NOT NULL CHECK (at_ms BETWEEN 1 AND 8640000000000000),
    digest TEXT NOT NULL CHECK (length(digest) = 64 AND length(CAST(digest AS BLOB)) = 64 AND digest NOT GLOB '*[^0-9a-f]*'),
    UNIQUE(epoch)
  ) STRICT;
  CREATE TABLE work_commands (
    sequence INTEGER PRIMARY KEY CHECK (sequence BETWEEN 1 AND 9007199254740991),
    owner TEXT NOT NULL CHECK (length(owner) = 36 AND length(CAST(owner AS BLOB)) = 36 AND substr(owner, 9, 1) = '-' AND substr(owner, 14, 1) = '-' AND substr(owner, 19, 1) = '-' AND substr(owner, 24, 1) = '-' AND length(replace(owner, '-', '')) = 32 AND replace(owner, '-', '') NOT GLOB '*[^0-9a-f]*'),
    epoch TEXT NOT NULL CHECK (length(epoch) = 64 AND length(CAST(epoch AS BLOB)) = 64 AND epoch NOT GLOB '*[^0-9a-f]*'),
    turn_id TEXT NOT NULL CHECK (length(turn_id) = 26 AND length(CAST(turn_id AS BLOB)) = 26 AND turn_id NOT GLOB '*[^0123456789ABCDEFGHJKMNPQRSTVWXYZ]*'),
    call_sha256 TEXT NOT NULL CHECK (length(call_sha256) = 64 AND length(CAST(call_sha256 AS BLOB)) = 64 AND call_sha256 NOT GLOB '*[^0-9a-f]*'),
    kind INTEGER NOT NULL CHECK (kind BETWEEN 1 AND 9007199254740991),
    source TEXT CHECK (length(CAST(source AS BLOB)) = 5 AND source GLOB 'o[0-9][0-9][0-9][0-9]'),
    ref TEXT CHECK (length(CAST(ref AS BLOB)) = 7 AND ref GLOB 'r[0-9][0-9][0-9][0-9][0-9][0-9]'),
    revision INTEGER CHECK (revision BETWEEN 1 AND 9007199254740991),
    last_step INTEGER CHECK (last_step BETWEEN 1 AND 9007199254740991),
    at_ms INTEGER NOT NULL CHECK (at_ms BETWEEN 1 AND 8640000000000000),
    digest TEXT NOT NULL CHECK (length(digest) = 64 AND length(CAST(digest AS BLOB)) = 64 AND digest NOT GLOB '*[^0-9a-f]*'),
    UNIQUE(turn_id, call_sha256)
  ) STRICT;
  CREATE INDEX work_command_epoch ON work_commands(epoch, sequence);
  CREATE TABLE work_results (
    sequence INTEGER PRIMARY KEY CHECK (sequence BETWEEN 1 AND 9007199254740991),
    command INTEGER NOT NULL CHECK (command BETWEEN 1 AND 9007199254740991),
    epoch TEXT NOT NULL CHECK (length(epoch) = 64 AND length(CAST(epoch AS BLOB)) = 64 AND epoch NOT GLOB '*[^0-9a-f]*'),
    code INTEGER NOT NULL CHECK (code BETWEEN 1 AND 9007199254740991),
    ref TEXT CHECK (length(CAST(ref AS BLOB)) = 7 AND ref GLOB 'r[0-9][0-9][0-9][0-9][0-9][0-9]'),
    outcome_sha256 TEXT CHECK (length(outcome_sha256) = 64 AND length(CAST(outcome_sha256 AS BLOB)) = 64 AND outcome_sha256 NOT GLOB '*[^0-9a-f]*'),
    outcome_digest TEXT CHECK (length(outcome_digest) = 64 AND length(CAST(outcome_digest AS BLOB)) = 64 AND outcome_digest NOT GLOB '*[^0-9a-f]*'),
    total INTEGER NOT NULL CHECK (total BETWEEN 0 AND 9007199254740991),
    accepted INTEGER NOT NULL CHECK (accepted BETWEEN 0 AND 9007199254740991),
    held INTEGER NOT NULL CHECK (held BETWEEN 0 AND 9007199254740991),
    deferred INTEGER NOT NULL CHECK (deferred BETWEEN 0 AND 9007199254740991),
    at_ms INTEGER NOT NULL CHECK (at_ms BETWEEN 1 AND 8640000000000000),
    digest TEXT NOT NULL CHECK (length(digest) = 64 AND length(CAST(digest AS BLOB)) = 64 AND digest NOT GLOB '*[^0-9a-f]*'),
    UNIQUE(command)
  ) STRICT;

  CREATE TRIGGER work_epoch_next BEFORE INSERT ON work_epochs WHEN
    NEW.sequence IS NOT (SELECT coalesce(max(sequence), 0) + 1 FROM work_epochs) OR
    EXISTS (SELECT 1 FROM work_epochs WHERE epoch = NEW.epoch)
    BEGIN SELECT RAISE(ABORT, 'Expected a fresh next recovery epoch'); END;
  CREATE TRIGGER work_command_next BEFORE INSERT ON work_commands WHEN
    NEW.sequence > 100000 OR NEW.sequence IS NOT (SELECT coalesce(max(sequence), 0) + 1 FROM work_commands) OR
    EXISTS (SELECT 1 FROM work_commands WHERE turn_id = NEW.turn_id AND call_sha256 = NEW.call_sha256) OR
    NEW.owner IS NOT (SELECT value FROM identity WHERE key = 'localId') OR
    NEW.epoch IS NOT (SELECT epoch FROM work_epochs ORDER BY sequence DESC LIMIT 1) OR
    CASE NEW.kind
      WHEN 1 THEN NEW.source IS NOT NULL AND (NEW.ref, NEW.revision, NEW.last_step) IS (NULL, NULL, NULL)
      WHEN 2 THEN NEW.source IS NULL AND NEW.ref IS NOT NULL AND NEW.revision BETWEEN 1 AND 256 AND NEW.last_step IS NOT NULL
      WHEN 3 THEN (NEW.source, NEW.ref, NEW.revision, NEW.last_step) IS (NULL, NULL, NULL, NULL)
      ELSE 0 END IS NOT 1
    BEGIN SELECT RAISE(ABORT, 'Expected the next closed work command within the limit'); END;
  CREATE TRIGGER work_result_next BEFORE INSERT ON work_results WHEN
    NEW.sequence > 100000 OR NEW.sequence IS NOT (SELECT coalesce(max(sequence), 0) + 1 FROM work_results) OR
    EXISTS (SELECT 1 FROM work_results WHERE command = NEW.command) OR
    NOT EXISTS (SELECT 1 FROM work_commands WHERE sequence = NEW.command AND epoch = NEW.epoch) OR
    NEW.code NOT IN (1, 2, 3, 4) OR
    (NEW.outcome_sha256 IS NULL) IS NOT (NEW.outcome_digest IS NULL) OR
    NEW.total > 100000 OR NEW.accepted + NEW.held + NEW.deferred > NEW.total
    BEGIN SELECT RAISE(ABORT, 'Expected one closed historical result for a work command'); END;
  CREATE TRIGGER work_epoch_no_update BEFORE UPDATE ON work_epochs
    BEGIN SELECT RAISE(ABORT, 'Work coordination history is immutable'); END;
  CREATE TRIGGER work_epoch_no_delete BEFORE DELETE ON work_epochs
    BEGIN SELECT RAISE(ABORT, 'Work coordination history is immutable'); END;
  CREATE TRIGGER work_command_no_update BEFORE UPDATE ON work_commands
    BEGIN SELECT RAISE(ABORT, 'Work coordination history is immutable'); END;
  CREATE TRIGGER work_command_no_delete BEFORE DELETE ON work_commands
    BEGIN SELECT RAISE(ABORT, 'Work coordination history is immutable'); END;
  CREATE TRIGGER work_result_no_update BEFORE UPDATE ON work_results
    BEGIN SELECT RAISE(ABORT, 'Work coordination history is immutable'); END;
  CREATE TRIGGER work_result_no_delete BEFORE DELETE ON work_results
    BEGIN SELECT RAISE(ABORT, 'Work coordination history is immutable'); END;
`;

/** V25: historical metadata only, never execution or delivery authority. */
export const MIGRATION_V25 = `
  CREATE TABLE work_execution_views (
    sequence INTEGER PRIMARY KEY CHECK(sequence BETWEEN 1 AND 100000),
    owner TEXT NOT NULL CHECK(length(owner) = 36),
    epoch TEXT NOT NULL CHECK(length(epoch) = 64 AND epoch NOT GLOB '*[^0-9a-f]*'),
    store_sha256 TEXT NOT NULL CHECK(length(store_sha256) = 64 AND store_sha256 NOT GLOB '*[^0-9a-f]*'),
    basis_sha256 TEXT NOT NULL CHECK(length(basis_sha256) = 64 AND basis_sha256 NOT GLOB '*[^0-9a-f]*'),
    capability_sha256 TEXT NOT NULL CHECK(length(capability_sha256) = 64 AND capability_sha256 NOT GLOB '*[^0-9a-f]*'),
    input_sha256 TEXT NOT NULL CHECK(length(input_sha256) = 64 AND input_sha256 NOT GLOB '*[^0-9a-f]*'),
    digest TEXT NOT NULL CHECK(length(digest) = 64 AND digest NOT GLOB '*[^0-9a-f]*'),
    generation INTEGER NOT NULL CHECK(generation > 0),
    execution_sequence INTEGER NOT NULL CHECK(execution_sequence BETWEEN 1 AND 100000),
    taken_id INTEGER NOT NULL CHECK(taken_id > 0),
    ref TEXT NOT NULL CHECK(length(ref) = 7 AND ref GLOB 'r[0-9][0-9][0-9][0-9][0-9][0-9]'),
    revision INTEGER NOT NULL CHECK(revision > 0),
    state TEXT NOT NULL,
    reason TEXT,
    result_sha256 TEXT,
    at_ms INTEGER NOT NULL CHECK(at_ms > 0),
    previous_sha256 TEXT,
    UNIQUE(owner, epoch, store_sha256, execution_sequence),
    CHECK((state = 'running' AND reason IS NULL AND result_sha256 IS NULL) OR
    (state = 'verified' AND reason IS NULL AND result_sha256 IS NOT NULL AND length(result_sha256) = 64 AND result_sha256 NOT GLOB '*[^0-9a-f]*') OR
    (state = 'failed' AND reason IS NOT NULL AND reason IN ('producer_failed','verification_failed') AND result_sha256 IS NULL) OR
    (state = 'interrupted' AND reason IS NOT NULL AND reason IN ('stage_away','stopped','binding_changed','hours_closed','deadline','restored','process_lost') AND result_sha256 IS NULL))
  ) STRICT;
  CREATE TRIGGER work_execution_view_next BEFORE INSERT ON work_execution_views WHEN
    NEW.sequence IS NOT (SELECT coalesce(max(sequence),0)+1 FROM work_execution_views) OR
    NEW.previous_sha256 IS NOT (SELECT digest FROM work_execution_views ORDER BY sequence DESC LIMIT 1) OR
    NEW.owner IS NOT (SELECT value FROM identity WHERE key = 'localId') OR
    NEW.epoch IS NOT (SELECT epoch FROM work_epochs ORDER BY sequence DESC LIMIT 1)
    BEGIN SELECT RAISE(ABORT, 'expected current execution metadata'); END;
  CREATE TRIGGER work_execution_view_no_update BEFORE UPDATE ON work_execution_views
    BEGIN SELECT RAISE(ABORT, 'execution metadata is immutable'); END;
  CREATE TRIGGER work_execution_view_no_delete BEFORE DELETE ON work_execution_views
    BEGIN SELECT RAISE(ABORT, 'execution metadata is immutable'); END;
`;

/** V26: what became of finished work, as codes only. History for the model to read, never permission to send. */
export const MIGRATION_V26 = `
  CREATE TABLE work_delivery_views (
    sequence INTEGER PRIMARY KEY CHECK(sequence > 0),
    owner TEXT NOT NULL CHECK(length(owner) = 36),
    epoch TEXT NOT NULL CHECK(length(epoch) = 64 AND epoch NOT GLOB '*[^0-9a-f]*'),
    store_sha256 TEXT NOT NULL CHECK(length(store_sha256) = 64 AND store_sha256 NOT GLOB '*[^0-9a-f]*'),
    digest TEXT NOT NULL CHECK(length(digest) = 64 AND digest NOT GLOB '*[^0-9a-f]*'),
    generation INTEGER NOT NULL CHECK(generation > 0),
    log TEXT NOT NULL,
    log_sequence INTEGER NOT NULL CHECK(log_sequence BETWEEN 1 AND 100000),
    execution_sequence INTEGER NOT NULL CHECK(execution_sequence BETWEEN 1 AND 100000),
    taken_id INTEGER NOT NULL CHECK(taken_id > 0),
    ref TEXT NOT NULL CHECK(length(ref) = 7 AND ref GLOB 'r[0-9][0-9][0-9][0-9][0-9][0-9]'),
    state TEXT NOT NULL,
    reason TEXT,
    at_ms INTEGER NOT NULL CHECK(at_ms > 0),
    previous_sha256 TEXT,
    UNIQUE(owner, epoch, store_sha256, log, log_sequence),
    CHECK((log = 'deliveries' AND state = 'packed' AND reason IS NULL) OR
    (log = 'deliveries' AND state = 'withdrawn' AND reason IS NOT NULL AND reason IN ('cancelled','too_late','kept_too_long','room','delivered','refused','not_received','duplicate')) OR
    (log = 'sendings' AND state IN ('sending','delivered','refused','accepted','rejected','paid') AND reason IS NULL) OR
    (log = 'sendings' AND state = 'absent' AND reason IS NOT NULL AND reason IN ('not_sent','not_there')) OR
    (log = 'sendings' AND state = 'delivered' AND reason IS NOT NULL AND reason = 'other_package'))
  ) STRICT;
  CREATE TRIGGER work_delivery_view_next BEFORE INSERT ON work_delivery_views WHEN
    NEW.sequence IS NOT (SELECT coalesce(max(sequence),0)+1 FROM work_delivery_views) OR
    NEW.previous_sha256 IS NOT (SELECT digest FROM work_delivery_views ORDER BY sequence DESC LIMIT 1) OR
    NEW.owner IS NOT (SELECT value FROM identity WHERE key = 'localId') OR
    NEW.epoch IS NOT (SELECT epoch FROM work_epochs ORDER BY sequence DESC LIMIT 1)
    BEGIN SELECT RAISE(ABORT, 'expected current delivery metadata'); END;
  CREATE TRIGGER work_delivery_view_no_update BEFORE UPDATE ON work_delivery_views
    BEGIN SELECT RAISE(ABORT, 'delivery metadata is immutable'); END;
  CREATE TRIGGER work_delivery_view_no_delete BEFORE DELETE ON work_delivery_views
    BEGIN SELECT RAISE(ABORT, 'delivery metadata is immutable'); END;
`;
