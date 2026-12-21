import type { ProductRun } from '@omnioperator/pd-contracts';
import type { Journal } from '@omnioperator/product-store';
import type { ThreadPage } from '@omnioperator/wb-contracts';

// PD09 and PD10 keep their existing engineering, approval and recovery lane.
// The routing decision belongs to the original run, never the current tab.
export function conversationMode(db: Journal, run: ProductRun): ThreadPage['items'][number]['mode'] {
  return run.mode === 'build' && db.get<{ direct?: true }>('binding', run.id)?.direct === true
    ? 'work'
    : run.mode;
}
