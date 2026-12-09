import React from 'react';
import { Routes, Route } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Sidebar } from '../components/Sidebar';
import { ConversationList } from '../components/ConversationList';
import { ChatWindow } from '../components/ChatWindow';
import { AnalyticsPage } from './AnalyticsPage';
import { QueuePage } from './QueuePage';
import { SettingsPage } from './SettingsPage';
import { TeamPage } from './TeamPage';
import { Link } from 'react-router-dom';
import { WorkspaceProvider } from '../state/WorkspaceProvider';
import { useWorkspaceSource } from '../data/useWorkspaceSource';

/* flex-1, not w-full: as a flex sibling of the fixed-width sidebar, w-full
   resolved to the whole container width and pushed the customer record off the
   edge, where it covered the thread's action buttons. */
const InboxView = () => (
    <div className="flex h-full min-w-[880px] flex-1">
        <ConversationList />
        <ChatWindow />
    </div>
);

/* Data fetching only exists inside the app, so the query client lives here
   rather than at the root — marketing pages never load react-query. */
const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: false } },
});

/**
 * `sandbox` is what `/example` is: the public demo, seeded per visitor, with no
 * account and no backend behind it. A real workspace reads itself from Postgres
 * as the signed-in user instead — same screens, same provider, different
 * source.
 */
export const DashboardPage = ({ sandbox = false }: { sandbox?: boolean }) => {
    const { source, loading } = useWorkspaceSource({ sandbox });

    if (loading) {
        return (
            <div className="flex h-screen w-full items-center justify-center bg-ground">
                <span
                    className="h-7 w-7 animate-spin rounded-full border-2 border-accent-600 border-t-transparent"
                    role="status"
                    aria-label="Opening your workspace"
                />
            </div>
        );
    }

    if (!source) {
        // Signed out, in no workspace, or deployed without a backend. Falling
        // through to the sandbox here would quietly show demo conversations on
        // a screen that is meant to show a real inbox, which is a worse failure
        // than saying so.
        return (
            <div className="flex h-screen w-full items-center justify-center bg-ground px-6">
                <div className="panel max-w-md p-8">
                    <p className="label">No workspace</p>
                    <h1 className="mt-3 text-[24px] leading-tight">Nothing to open yet</h1>
                    <p className="mt-3 text-[14px] leading-relaxed text-neutral-700">
                        This inbox needs a workspace and a session behind it. If you are looking for the
                        product, the demo runs on seeded data and needs neither.
                    </p>
                    <Link to="/example" className="btn btn-primary mt-6">
                        Open the demo inbox
                    </Link>
                </div>
            </div>
        );
    }

    return (
        <QueryClientProvider client={queryClient}>
            <WorkspaceProvider source={source}>
                <div className="flex h-screen w-full overflow-x-auto bg-ground text-ink">
                    <Sidebar />
                    <Routes>
                        <Route index element={<InboxView />} />
                        <Route path="queue" element={<QueuePage />} />
                        <Route path="analytics" element={<AnalyticsPage />} />
                        <Route path="settings" element={<SettingsPage />} />
                        <Route path="team" element={<TeamPage />} />
                    </Routes>
                </div>
            </WorkspaceProvider>
        </QueryClientProvider>
    );
};
