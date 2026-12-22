import { FEATURE_KEYS } from '../../../models/features';
import type { FeatureKey } from '../../../models/features';

// The only deployment features a read-only customer sees (if the deployment has them on). An
// allowlist, so a new feature stays hidden from customers by default.
const VIEWER_FEATURE_KEYS: FeatureKey[] = ['item-images', 'item-attachments'];

export function viewerFeatures(features: Record<FeatureKey, boolean>): Record<FeatureKey, boolean> {
  return Object.fromEntries(
    FEATURE_KEYS.map((key) => [key, features[key] && VIEWER_FEATURE_KEYS.includes(key)])
  ) as Record<FeatureKey, boolean>;
}
