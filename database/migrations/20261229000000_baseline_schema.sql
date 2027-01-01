-- migrate:up
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

CREATE OR REPLACE FUNCTION trigger_set_timestamp()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TABLE IF NOT EXISTS users (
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

CREATE UNIQUE INDEX IF NOT EXISTS users_github_id_key ON users (github_id) WHERE github_id IS NOT NULL;

DROP TRIGGER IF EXISTS set_timestamp_users ON users;
CREATE TRIGGER set_timestamp_users
BEFORE UPDATE ON users
FOR EACH ROW EXECUTE PROCEDURE trigger_set_timestamp();

CREATE TABLE IF NOT EXISTS workspaces (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    owner_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    title VARCHAR(255) NOT NULL DEFAULT 'Untitled Project',
    description TEXT,
    is_public BOOLEAN DEFAULT false,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_workspaces_owner ON workspaces(owner_id);

DROP TRIGGER IF EXISTS set_timestamp_workspaces ON workspaces;
CREATE TRIGGER set_timestamp_workspaces
BEFORE UPDATE ON workspaces
FOR EACH ROW EXECUTE PROCEDURE trigger_set_timestamp();

DO $$ BEGIN
  CREATE TYPE collaborator_role AS ENUM ('viewer', 'editor', 'admin');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS workspace_collaborators (
    workspace_id UUID NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role collaborator_role NOT NULL DEFAULT 'viewer',
    joined_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (workspace_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_collaborators_user ON workspace_collaborators(user_id);
CREATE INDEX IF NOT EXISTS idx_collab_auth ON workspace_collaborators (workspace_id, user_id) INCLUDE (role);

DO $$ BEGIN
  CREATE TYPE node_type AS ENUM ('file', 'directory');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS files (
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

CREATE UNIQUE INDEX IF NOT EXISTS unique_name_root ON files (workspace_id, name) WHERE parent_id IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS unique_name_child ON files (workspace_id, parent_id, name) WHERE parent_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_files_parent ON files(parent_id);
CREATE INDEX IF NOT EXISTS idx_files_tree ON files (workspace_id, parent_id, type DESC, name ASC) INCLUDE (id, language);

DROP TRIGGER IF EXISTS set_timestamp_files ON files;
CREATE TRIGGER set_timestamp_files
BEFORE UPDATE ON files
FOR EACH ROW EXECUTE PROCEDURE trigger_set_timestamp();

DO $$ BEGIN
  CREATE TYPE execution_status AS ENUM ('success', 'failed', 'timeout', 'error');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS execution_history (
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

CREATE INDEX IF NOT EXISTS idx_executions_workspace ON execution_history(workspace_id);
CREATE INDEX IF NOT EXISTS idx_executions_user ON execution_history(user_id);
CREATE INDEX IF NOT EXISTS idx_executions_executed_at ON execution_history(executed_at);

CREATE TABLE IF NOT EXISTS file_updates (
    file_id    UUID NOT NULL REFERENCES files(id) ON DELETE CASCADE,
    seq        BIGSERIAL,
    update     BYTEA NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (file_id, seq)
);

CREATE TABLE IF NOT EXISTS git_blobs (
    hash       CHAR(64)     PRIMARY KEY,
    data       BYTEA,
    content    TEXT,
    size_bytes BIGINT       NOT NULL CHECK (size_bytes >= 0),
    created_at TIMESTAMPTZ  DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_git_blobs_size ON git_blobs(size_bytes);

CREATE TABLE IF NOT EXISTS git_trees (
    hash       CHAR(64)     PRIMARY KEY,
    entries    JSONB        NOT NULL,
    created_at TIMESTAMPTZ  DEFAULT NOW()
);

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

DO $$ BEGIN
  ALTER TABLE files
    ADD CONSTRAINT files_blob_hash_fkey FOREIGN KEY (blob_hash) REFERENCES git_blobs(hash) ON DELETE SET NULL;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

-- migrate:down
DROP TABLE IF EXISTS execution_history CASCADE;
DROP TABLE IF EXISTS file_updates CASCADE;
DROP TABLE IF EXISTS git_commits CASCADE;
DROP TABLE IF EXISTS git_trees CASCADE;
DROP TABLE IF EXISTS git_blobs CASCADE;
DROP TABLE IF EXISTS files CASCADE;
DROP TABLE IF EXISTS workspace_collaborators CASCADE;
DROP TABLE IF EXISTS workspaces CASCADE;
DROP TABLE IF EXISTS users CASCADE;
DROP TYPE IF EXISTS node_type CASCADE;
DROP TYPE IF EXISTS collaborator_role CASCADE;
DROP TYPE IF EXISTS execution_status CASCADE;
DROP FUNCTION IF EXISTS trigger_set_timestamp() CASCADE;

