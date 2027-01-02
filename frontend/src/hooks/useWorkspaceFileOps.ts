import { useState, useCallback, type Dispatch, type MutableRefObject, type SetStateAction } from 'react';
import { type NavigateFunction } from 'react-router-dom';
import type { AppFile } from '../components/Sidebar/Sidebar';
import { getNexusToken } from '../lib/tokenStorage';
import {
  fetchWorkspaceFiles,
  createFile as apiCreateFile,
  deleteFile as apiDeleteFile,
  exportWorkspace as apiExportWorkspace,
} from '../api/workspace';
import { createSnapshot as apiCreateSnapshot } from '../api/snapshots';

interface EditorHandle {
  setValue(value: string): void;
}

interface UseWorkspaceFileOpsArgs {
  workspaceId: string | null;
  urlWorkspaceId: string | undefined;
  workspaceTitle: string;
  files: AppFile[];
  activeFile: AppFile | null;
  setFiles: Dispatch<SetStateAction<AppFile[]>>;
  editorRef: MutableRefObject<EditorHandle | null>;
  navigateRef: MutableRefObject<NavigateFunction>;
  broadcastFileTreeUpdate: () => void;
  addToast: (msg: string, type: 'success' | 'error' | 'info') => void;
}

export function useWorkspaceFileOps({
  workspaceId,
  urlWorkspaceId,
  workspaceTitle,
  files,
  activeFile,
  setFiles,
  editorRef,
  navigateRef,
  broadcastFileTreeUpdate,
  addToast,
}: UseWorkspaceFileOpsArgs) {
  const [isSnapshotting, setIsSnapshotting] = useState(false);

  const fetchFiles = useCallback(async (wsId: string) => {
    try {
      const token = getNexusToken();
      const data = await fetchWorkspaceFiles(token, wsId);
      setFiles(data);
    } catch (err) {
      console.error('Failed to fetch files', err);
    }
  }, [setFiles]);

  const handleFileCreate = useCallback(async (
    name: string,
    type: 'file' | 'directory',
    language: string | null,
    parentId: string | null
  ) => {
    if (!workspaceId) return;
    const tempId = `temp_${Date.now()}`;
    const optimisticFile: AppFile = {
      id: tempId,
      name,
      type,
      parent_id: parentId,
      language: language || (type === 'file' ? 'plaintext' : null),
    };

    setFiles(prev => [...prev, optimisticFile].sort((a, b) => a.name.localeCompare(b.name)));

    try {
      const token = getNexusToken();
      const newFile = await apiCreateFile(token, workspaceId, { name, type, parent_id: parentId, language });
      setFiles(prev => {
        const withoutTemp = prev.filter(f => f.id !== tempId);
        if (withoutTemp.some(f => f.id === newFile.id)) return withoutTemp;
        return [...withoutTemp, newFile].sort((a, b) => a.name.localeCompare(b.name));
      });
      broadcastFileTreeUpdate();
      if (type === 'file') navigateRef.current(`/${urlWorkspaceId}/${newFile.id}`);
    } catch (err) {
      setFiles(prev => prev.filter(f => f.id !== tempId));
      addToast(err instanceof Error ? err.message : 'Failed to create file', 'error');
    }
  }, [workspaceId, urlWorkspaceId, broadcastFileTreeUpdate, addToast, setFiles, navigateRef]);

  const handleFileDelete = useCallback(async (id: string) => {
    if (!workspaceId) return;
    const targetFile = files.find(f => f.id === id);
    setFiles(prev => prev.filter(f => f.id !== id));
    if (activeFile?.id === id) editorRef.current?.setValue('');

    try {
      const token = getNexusToken();
      await apiDeleteFile(token, workspaceId, id);
      broadcastFileTreeUpdate();
    } catch {
      if (targetFile) {
        setFiles(prev => [...prev, targetFile].sort((a, b) => a.name.localeCompare(b.name)));
      }
      addToast('Failed to delete file', 'error');
    }
  }, [workspaceId, activeFile?.id, files, broadcastFileTreeUpdate, addToast, setFiles, editorRef]);

  const handleExportWorkspace = useCallback(async () => {
    try {
      const token = getNexusToken();
      const blob = await apiExportWorkspace(token, workspaceId!);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${workspaceTitle || 'workspace'}.zip`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch (err) {
      addToast(`Failed to export: ${err instanceof Error ? err.message : 'Unknown error'}`, 'error');
    }
  }, [workspaceId, workspaceTitle, addToast]);

  const handleCreateSnapshot = useCallback(async (label: string) => {
    if (!workspaceId || isSnapshotting) return;
    setIsSnapshotting(true);
    try {
      const token = getNexusToken();
      const data = await apiCreateSnapshot(token, workspaceId, label);
      addToast(`Snapshot saved: "${data.label}"`, 'success');
    } catch (err) {
      addToast(err instanceof Error ? err.message : 'Failed to create snapshot', 'error');
    } finally {
      setIsSnapshotting(false);
    }
  }, [workspaceId, isSnapshotting, addToast]);

  return {
    isSnapshotting,
    fetchFiles,
    handleFileCreate,
    handleFileDelete,
    handleExportWorkspace,
    handleCreateSnapshot,
  };
}
