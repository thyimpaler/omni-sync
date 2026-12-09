import React from 'react';

/**
 * The shape of the list before its rows arrive.
 *
 * It mirrors the row it stands in for — same height, same hairline, same two
 * columns — so the screen does not jump when the data lands.
 */
export const SkeletonLoader = ({ count = 5, label = 'Loading' }: { count?: number; label?: string }) => (
    <div role="status" aria-label={label} className="animate-pulse">
        {Array.from({ length: count }, (_, index) => (
            <div key={index} className="flex items-start justify-between gap-3 border-b px-4 py-3 rule-soft">
                <div className="min-w-0 flex-1">
                    <div className="h-[14px] w-2/5 bg-neutral-300" />
                    <div className="mt-2 h-[11px] w-1/4 bg-neutral-200" />
                    <div className="mt-2 h-[11px] w-3/4 bg-neutral-200" />
                </div>
                <div className="h-[26px] w-[58px] shrink-0 bg-neutral-200" />
            </div>
        ))}
    </div>
);
