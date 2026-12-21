import { buildFindings } from '../findings';
import { decideValidateOnlyOutcome } from '../flow/item-flow';

// "Promote what is clear, rerun what isn't": validate-only settles clean items and escalates unclear ones
// to a full run — except intake conflicts, which only a person can resolve.
describe('decideValidateOnlyOutcome', () => {
  test('clear (auto-approvable) → settle', () => {
    expect(decideValidateOnlyOutcome([], true)).toBe('settle');
  });

  test('clean findings but grade below the validate-only floor → escalate', () => {
    expect(decideValidateOnlyOutcome([], false)).toBe('escalate');
  });

  test('missing required field → escalate', () => {
    const findings = buildFindings({ missingRequired: ['Prozessor'] }, null);
    expect(decideValidateOnlyOutcome(findings, false)).toBe('escalate');
  });

  test('intake conflict → settle (to review), even alongside a gap', () => {
    const findings = buildFindings(
      { missingRequired: ['Prozessor'], ambiguousFields: { RAM: { itemValue: '8 GB', intakeValue: '16 GB' } } },
      null
    );
    expect(decideValidateOnlyOutcome(findings, false)).toBe('settle');
  });
});
