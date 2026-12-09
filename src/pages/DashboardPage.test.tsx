import React from 'react';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';

import { DashboardPage } from './DashboardPage';
import { createSandboxSource } from '../data/sandbox-source';
import type { SourceState } from '../data/useWorkspaceSource';

const state = vi.hoisted(() => ({ current: { source: null, loading: false } as SourceState }));

vi.mock('../data/useWorkspaceSource', () => ({
    useWorkspaceSource: () => state.current,
}));

const mount = (sandbox = false) =>
    render(
        <MemoryRouter>
            <DashboardPage sandbox={sandbox} />
        </MemoryRouter>
    );

describe('DashboardPage', () => {
    it('waits rather than deciding while the workspace is still being worked out', () => {
        state.current = { source: null, loading: true };
        mount();

        expect(screen.getByRole('status', { name: 'Opening your workspace' })).toBeInTheDocument();
    });

    it('says there is nothing to open rather than quietly showing the demo', async () => {
        // Falling through to the sandbox here would put seeded conversations on
        // a screen meant to show a real inbox — a signed-out visitor would have
        // no way to tell they were reading fiction.
        state.current = { source: null, loading: false };
        mount();

        expect(screen.getByRole('heading', { name: 'Nothing to open yet' })).toBeInTheDocument();
        expect(screen.queryByText('Amanda Smith')).not.toBeInTheDocument();
        expect(screen.getByRole('link', { name: /open the demo inbox/i })).toHaveAttribute(
            'href',
            '/example'
        );
    });

    it('opens the inbox when there is a workspace to open', async () => {
        state.current = { source: createSandboxSource(), loading: false };
        mount(true);

        // Her name is in the list and again in the open thread's header.
        expect(await screen.findAllByText('Amanda Smith', {}, { timeout: 10_000 })).not.toHaveLength(0);
        expect(screen.queryByRole('heading', { name: 'Nothing to open yet' })).not.toBeInTheDocument();
    });
});
