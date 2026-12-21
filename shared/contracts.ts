/**
 * Canonical shared TypeScript contracts across NexusIDE backend & frontend.
 * Uses pure erasable type/interface syntax for compatibility with both NodeNext and Vite bundlers.
 */

export type WorkspaceRole = 'owner' | 'admin' | 'editor' | 'viewer';
export type UserRole = 'admin' | 'editor' | 'viewer';

export interface AuthorInfo {
  userId?: string | undefined;
  username: string;
  color: string;
}

export interface AuthorRange {
  start: number;
  end: number;
  clientId: number;
}

export interface TimelineStepDTO {
  stepIndex: number;
  text: string;
  authorRanges: AuthorRange[];
}

export interface FileHistoryDTO {
  yjsState?: string | undefined;
  authorMap: Record<string, AuthorInfo>;
  updates?: string[] | undefined;
  totalSteps?: number | undefined;
  steps?: TimelineStepDTO[] | undefined;
}

export interface SnapshotDTO {
  id: string;
  label: string;
  created_at: string;
  created_by?: string | undefined;
  workspace_id?: string | undefined;
  root_tree_hash?: string | undefined;
  parent_commit_id?: string | null | undefined;
}

export interface SnapshotFileDiffDTO {
  path: string;
  language: string | null;
  snapshot_content: string | null;
  live_content: string | null;
}

export interface YTextInternalNode {
  deleted: boolean;
  content?: { getContent?: () => unknown } | undefined;
  id: { client: number };
  right: YTextInternalNode | null;
}

export interface YTextWithInternalStart {
  _start?: YTextInternalNode | null | undefined;
}
