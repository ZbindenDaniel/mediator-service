import React, { useState } from 'react';
import { REMOVAL_NOTE_MAX_LENGTH, REMOVAL_REASONS, REMOVAL_REASON_WRONG_ENTRY } from '../../../../models';
import type { RemovalReason } from '../../../../models';

export interface RemovalChoice {
  reason: RemovalReason | null;
  note: string;
}

interface Props {
  prompt: string;
  // Instances are deleted for "Falsch erfasst"; bulk units only drop by one, so no warning there.
  deletesOnWrongEntry: boolean;
  onChange: (choice: RemovalChoice) => void;
}

// Lives inside dialogService.confirm (which only resolves a boolean), so it reports every change upward
// the same way the bulk KI form does instead of returning a value.
export default function RemovalReasonForm({ prompt, deletesOnWrongEntry, onChange }: Props) {
  const [choice, setChoice] = useState<RemovalChoice>({ reason: null, note: '' });

  function update(next: RemovalChoice) {
    setChoice(next);
    onChange(next);
  }

  return (
    <div className="removal-reason-form">
      <p>{prompt}</p>
      <label className="filter-control">
        <span>Grund (optional)</span>
        <select
          aria-label="Grund der Entnahme"
          value={choice.reason ?? ''}
          onChange={(event) => update({ ...choice, reason: (event.target.value || null) as RemovalReason | null })}
        >
          <option value="">keine Angabe</option>
          {REMOVAL_REASONS.map((entry) => (
            <option key={entry.value} value={entry.value}>{entry.label}</option>
          ))}
        </select>
      </label>
      <label className="filter-control">
        <span>Notiz (optional)</span>
        <input
          type="text"
          aria-label="Notiz zur Entnahme"
          maxLength={REMOVAL_NOTE_MAX_LENGTH}
          value={choice.note}
          onChange={(event) => update({ ...choice, note: event.target.value })}
        />
      </label>
      {deletesOnWrongEntry && choice.reason === REMOVAL_REASON_WRONG_ENTRY && (
        <p className="removal-reason-form__warning" role="alert">
          Falsch erfasst: Der Eintrag wird gelöscht statt entnommen.
        </p>
      )}
    </div>
  );
}
