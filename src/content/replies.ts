/** The slash commands the reply box offers. Phase 5 moves these to the
 * `saved_replies` table, where a workspace can edit its own. */
import type { CannedReply } from '../types';

export const cannedReplies: CannedReply[] = [
    { command: '/refund', label: 'start a refund' },
    { command: '/quote', label: 'bulk pricing' },
    { command: '/track', label: 'delivery status' },
    { command: '/note', label: 'internal' },
];
