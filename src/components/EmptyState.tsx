import React from 'react';
import type { ReactNode } from 'react';

/**
 * What a list says when there is genuinely nothing in it.
 *
 * Not the same thing as a failed load, and not the same thing as a filter that
 * matched nothing — a reader needs to be able to tell those three apart, so
 * each has its own words.
 */
export const EmptyState = ({
    title,
    description,
    children,
}: {
    title: string;
    description?: string;
    children?: ReactNode;
}) => (
    <div className="flex h-full flex-col items-center justify-center px-6 py-16 text-center">
        <p className="label">{title}</p>
        {description && <p className="mt-3 max-w-sm text-[14px] text-neutral-700">{description}</p>}
        {children && <div className="mt-5">{children}</div>}
    </div>
);
