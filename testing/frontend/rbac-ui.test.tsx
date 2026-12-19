import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import IdeHeader from '../../frontend/src/components/Ide/IdeHeader';
import { WorkspaceProvider } from '../../frontend/src/context/WorkspaceContext';
import { ConnectionProvider } from '../../frontend/src/context/ConnectionContext';

function renderHeader(userRole: 'admin' | 'editor' | 'viewer', isBlameOpen = false) {
  const noop = vi.fn();
  return render(
    <MemoryRouter>
      <WorkspaceProvider
        value={{
          workspaceId: 'ws-123',
          workspaceTitle: 'Distributed-Systems-Demo',
          userRole,
          user: { id: 'u-1', username: 'demo' },
        }}
      >
        <ConnectionProvider value={{ connectionStatus: 'connected', presenceSocket: null }}>
          <IdeHeader
            activeCollaborators={[]}
            typingUsers={new Set()}
            files={[]}
            activeFileId={null}
            urlWorkspaceId="ws-123"
            isActiveMembersOpen={false}
            isBlameOpen={isBlameOpen}
            onToggleActiveMembers={noop}
            onJumpToUser={noop}
            onShare={noop}
            onExport={noop}
            onSnapshot={noop}
            onHideBlame={noop}
            onLogout={noop}
          />
        </ConnectionProvider>
      </WorkspaceProvider>
    </MemoryRouter>
  );
}

describe('IdeHeader RBAC & Controls (Real Component)', () => {
  it('renders admin role badge and snapshot creation title', () => {
    renderHeader('admin');
    expect(screen.getByText('Distributed-Systems-Demo')).toBeInTheDocument();
    expect(screen.getByText('admin')).toBeInTheDocument();
    expect(screen.getByTitle('Create snapshot / view history')).toBeInTheDocument();
  });

  it('renders viewer role badge and read-only history tooltip', () => {
    renderHeader('viewer');
    expect(screen.getByText('viewer')).toBeInTheDocument();
    expect(screen.getByTitle('View snapshot history')).toBeInTheDocument();
    expect(screen.queryByText('Hide Blame')).not.toBeInTheDocument();
  });

  it('shows Hide Blame button when blame annotations are open', () => {
    renderHeader('editor', true);
    const btn = screen.getByTitle('Hide Blame Annotations');
    expect(btn).toBeInTheDocument();
    fireEvent.click(btn);
  });
});
