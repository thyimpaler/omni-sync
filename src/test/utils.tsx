import React from 'react';
import type { ReactElement, ReactNode } from 'react';
import { render } from '@testing-library/react';
import type { RenderOptions } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { WorkspaceProvider } from '../state/WorkspaceProvider';
import type { WorkspaceSource } from '../data/source';

/**
 * A query client per render: tests must not share a cache, or one test's
 * optimistic update becomes the next one's starting state.
 *
 * Retries are off because a test that is meant to see a failure should see it
 * at once rather than after react-query's backoff.
 */
const testQueryClient = () =>
    new QueryClient({
        defaultOptions: {
            queries: { retry: false, refetchOnWindowFocus: false },
            mutations: { retry: false },
        },
    });

const Providers = ({ children, source }: { children: ReactNode; source?: WorkspaceSource }) => (
    <MemoryRouter>
        <QueryClientProvider client={testQueryClient()}>
            <WorkspaceProvider source={source}>{children}</WorkspaceProvider>
        </QueryClientProvider>
    </MemoryRouter>
);

/**
 * Renders inside the router and workspace state the product screens expect.
 * Pass a `source` to render against something other than the sandbox — a stub
 * that fails, for instance, which is how the error states are tested.
 */
export const renderWithWorkspace = (
    ui: ReactElement,
    { source, ...options }: Omit<RenderOptions, 'wrapper'> & { source?: WorkspaceSource } = {}
) =>
    render(ui, {
        wrapper: ({ children }) => <Providers source={source}>{children}</Providers>,
        ...options,
    });
