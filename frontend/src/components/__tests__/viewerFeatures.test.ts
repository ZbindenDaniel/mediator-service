import { FEATURE_KEYS } from '../../../../models/features';
import type { FeatureKey } from '../../../../models/features';
import { viewerFeatures } from '../../lib/viewer';

const all = (on: boolean) => Object.fromEntries(FEATURE_KEYS.map((k) => [k, on])) as Record<FeatureKey, boolean>;

describe('viewerFeatures', () => {
  it('leaves a customer only pictures and attachments', () => {
    const result = viewerFeatures(all(true));
    expect(FEATURE_KEYS.filter((k) => result[k])).toEqual(['item-images', 'item-attachments']);
  });

  it('never switches on what the deployment has off', () => {
    expect(Object.values(viewerFeatures(all(false))).some(Boolean)).toBe(false);
  });
});
