-- Purpose: Enables UUID generation inside the database registry.
-- Design Decisions: Using uuid-ossp for distributed primary key generation avoids auto-increment ID leaks.
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- Drop existing tables to ensure a clean state (Idempotent schema migration)
DROP TABLE IF EXISTS execution_history CASCADE;
DROP TABLE IF EXISTS file_updates CASCADE;
DROP TABLE IF EXISTS snapshot_files CASCADE;
DROP TABLE IF EXISTS workspace_snapshots CASCADE;
DROP TABLE IF EXISTS files CASCADE;
DROP TABLE IF EXISTS workspace_collaborators CASCADE;
DROP TABLE IF EXISTS workspaces CASCADE;
DROP TABLE IF EXISTS users CASCADE;
DROP TYPE IF EXISTS node_type CASCADE;
DROP TYPE IF EXISTS collaborator_role CASCADE;
DROP TYPE IF EXISTS execution_status CASCADE;
-- CAS Merkle DAG tables (dropped here for clean-slate schema re-runs)
DROP TABLE IF EXISTS git_commits CASCADE;
DROP TABLE IF EXISTS git_trees CASCADE;
DROP TABLE IF EXISTS git_blobs CASCADE;

-- Purpose: Updates the updated_at timestamp attribute before any row update query commits.
-- Under the Hood: Intercepts the row payload update and sets NEW.updated_at to current timestamp.
-- Complexity: Time Complexity O(1), Space Complexity O(1).
CREATE OR REPLACE FUNCTION trigger_set_timestamp()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- 1. USERS TABLE
-- Purpose: Persists developer accounts, emails, encrypted passwords, and optional GitHub OAuth tokens.
-- Design Decisions: github_token is stored with length 1024 to support secure scoped API key headers.
-- Security: email and username are marked UNIQUE to block duplicate record allocations.
CREATE TABLE users (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    username VARCHAR(50) UNIQUE NOT NULL,
    email VARCHAR(255) UNIQUE NOT NULL,
    password_hash VARCHAR(255),
    github_id VARCHAR(255),
    github_token VARCHAR(1024),
    avatar_url VARCHAR(1024),
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- Partial unique index skips NULL github_id rows so non-OAuth users don't bloat the index.
CREATE UNIQUE INDEX IF NOT EXISTS users_github_id_key ON users (github_id) WHERE github_id IS NOT NULL;

CREATE TRIGGER set_timestamp_users
BEFORE UPDATE ON users
FOR EACH ROW EXECUTE PROCEDURE trigger_set_timestamp();

-- 2. WORKSPACES TABLE
-- Purpose: Stores active developer projects, directories, metadata, and visibility flags.
-- Under the Hood: ON DELETE CASCADE forces deletion of child files and collaborators when a workspace is deleted.
CREATE TABLE workspaces (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    owner_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title VARCHAR(255) NOT NULL DEFAULT 'Untitled Project',
    description TEXT,
    is_public BOOLEAN DEFAULT false,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

-- Purpose: Speeds up filter scans matching owner_id.
-- Complexity: Search query index search O(log W).
CREATE INDEX idx_workspaces_owner ON workspaces(owner_id);

CREATE TRIGGER set_timestamp_workspaces
BEFORE UPDATE ON workspaces
FOR EACH ROW EXECUTE PROCEDURE trigger_set_timestamp();

-- 3. WORKSPACE COLLABORATORS (Role-based access controls)
-- Purpose: Enforces weights-based access hierarchies (viewer, editor, admin) per user per workspace.
-- Design Decisions: Uses a composite primary key (workspace_id, user_id) to prevent duplicate user mappings.
CREATE TYPE collaborator_role AS ENUM ('viewer', 'editor', 'admin');

CREATE TABLE workspace_collaborators (
    workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role collaborator_role NOT NULL DEFAULT 'viewer',
    joined_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (workspace_id, user_id)
);

CREATE INDEX idx_collaborators_user ON workspace_collaborators(user_id);
-- Covering index for instantaneous RBAC role authorization (Index-Only Scans)
CREATE INDEX IF NOT EXISTS idx_collab_auth ON workspace_collaborators (workspace_id, user_id) INCLUDE (role);

-- 4. FILES & DIRECTORIES TABLE
-- Purpose: Models virtual filesystem directory trees for sandboxes.
-- Design Decisions: parent_id self-references the files table. A NULL value represents a root-level file.
--                   yjs_state stores binary CRDT vectors. author_map persists cursor identity keys.
CREATE TYPE node_type AS ENUM ('file', 'directory');

CREATE TABLE files (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    parent_id UUID,
    name VARCHAR(255) NOT NULL,
    type node_type NOT NULL,
    content TEXT,
    yjs_state BYTEA,
    blob_hash CHAR(64),
    author_map JSONB DEFAULT '{}'::jsonb,
    language VARCHAR(50),
    size_bytes BIGINT DEFAULT 0 CHECK (size_bytes >= 0),
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (workspace_id, id),
    FOREIGN KEY (workspace_id, parent_id) REFERENCES files(workspace_id, id) ON DELETE CASCADE
);

-- Purpose: Prevents folder path duplication.
-- Under the Hood: Enforces name uniqueness within the same parent folder (parent_id) or root scope.
CREATE UNIQUE INDEX unique_name_root ON files (workspace_id, name) WHERE parent_id IS NULL;
CREATE UNIQUE INDEX unique_name_child ON files (workspace_id, parent_id, name) WHERE parent_id IS NOT NULL;

CREATE INDEX idx_files_parent ON files(parent_id);
-- Covering index for UI file tree navigation (Index-Only Scans with 0 table heap fetches).
-- Leading workspace_id also serves workspace-wide scans (no separate idx_files_workspace needed).
CREATE INDEX IF NOT EXISTS idx_files_tree ON files (workspace_id, parent_id, type DESC, name ASC) INCLUDE (id, language);

CREATE TRIGGER set_timestamp_files
BEFORE UPDATE ON files
FOR EACH ROW EXECUTE PROCEDURE trigger_set_timestamp();

-- 5. EXECUTION HISTORY LOGS
-- Purpose: Logs compiler execution histories, duration metrics, and resource footprints.
CREATE TYPE execution_status AS ENUM ('success', 'failed', 'timeout', 'error');

CREATE TABLE execution_history (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    user_id UUID REFERENCES users(id) ON DELETE SET NULL,
    language VARCHAR(50) NOT NULL,
    code_snapshot TEXT NOT NULL,
    output TEXT,
    status execution_status NOT NULL,
    duration_ms INTEGER,
    memory_usage_bytes BIGINT,
    cpu_usage_percent NUMERIC(5, 2),
    file_name VARCHAR(255),
    executed_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX idx_executions_workspace ON execution_history(workspace_id);
CREATE INDEX idx_executions_user ON execution_history(user_id);
CREATE INDEX idx_executions_executed_at ON execution_history(executed_at);

-- 5b. FILE UPDATE STREAM (Timelapse replay buffers)
-- Purpose: Logs incremental binary Yjs character modifications.
-- Under the Hood: Stores raw update vectors in sequence. The timelapse replayer reads these 
--               ordered by seq to reconstruct editing history.
-- Design Decisions: Using BYTEA for update payloads stores raw binary streams efficiently.
CREATE TABLE file_updates (
    file_id    UUID NOT NULL REFERENCES files(id) ON DELETE CASCADE,
    seq        BIGSERIAL,
    update     BYTEA NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (file_id, seq)
);
-- Note: PRIMARY KEY (file_id, seq) already serves file_id lookups and chronological seq scans
-- without duplicating unbounded BYTEA `update` payloads inside a B-tree INCLUDE list.

-- 6. LEGACY SNAPSHOT TABLES REMOVED
-- workspace_snapshots and snapshot_files have been superseded by the CAS Merkle DAG
-- tables below (git_commits, git_trees, git_blobs). DROP TABLE IF EXISTS at the top
-- remains so clean-slate resets clean up older databases.

-- =============================================================================
-- 8. GIT-BASED CONTENT-ADDRESSABLE STORAGE (CAS) MERKLE DAG
-- =============================================================================
-- Purpose: Git-like snapshot deduplication engine with a three-layer Merkle DAG:
--          blobs (raw files, offloaded to S3/MinIO when enabled), trees (directory manifests),
--          and commits (per-workspace checkpoint chain capped at 10 per workspace).

-- 8a. GIT BLOBS
-- Note: `data` and `content` are nullable so S3/MinIO-offloaded blobs only store metadata here.
CREATE TABLE IF NOT EXISTS git_blobs (
    hash       CHAR(64)     PRIMARY KEY,   -- SHA-256 hex digest of file content
    data       BYTEA,                      -- Binary payload (empty/NULL when offloaded to S3/MinIO)
    content    TEXT,                       -- Legacy nullable text column
    size_bytes BIGINT       NOT NULL CHECK (size_bytes >= 0),
    created_at TIMESTAMPTZ  DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_git_blobs_size ON git_blobs(size_bytes);

-- 8b. GIT TREES
CREATE TABLE IF NOT EXISTS git_trees (
    hash       CHAR(64)     PRIMARY KEY,   -- SHA-256 hex digest of sorted JSON entries
    entries    JSONB        NOT NULL,      -- Array of { name, type, hash, path, language, sizeBytes }
    created_at TIMESTAMPTZ  DEFAULT NOW()
);

-- 8c. GIT COMMITS
-- Note: `hash` and `message` are kept alongside `id`/`label` to match existing repository inserts
--       and stress tests. `created_by` uses ON DELETE SET NULL so deleting one collaborator does
--       not erase shared workspace snapshots.
CREATE TABLE IF NOT EXISTS git_commits (
    id               UUID         PRIMARY KEY DEFAULT uuid_generate_v4(),
    hash             CHAR(64)     UNIQUE,
    workspace_id     UUID         NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    parent_commit_id UUID         REFERENCES git_commits(id) ON DELETE SET NULL,
    root_tree_hash   CHAR(64)     NOT NULL REFERENCES git_trees(hash),
    label            VARCHAR(255) NOT NULL DEFAULT 'Checkpoint',
    message          TEXT,
    created_by       UUID         REFERENCES users(id) ON DELETE SET NULL,
    created_at       TIMESTAMPTZ  DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_git_commits_parent  ON git_commits(parent_commit_id);
CREATE INDEX IF NOT EXISTS idx_git_commits_created ON git_commits(workspace_id, created_at DESC) INCLUDE (id, root_tree_hash, label, created_by);

-- Add FK from files.blob_hash to git_blobs(hash) now that git_blobs exists.
ALTER TABLE files
  ADD CONSTRAINT files_blob_hash_fkey FOREIGN KEY (blob_hash) REFERENCES git_blobs(hash) ON DELETE SET NULL;
