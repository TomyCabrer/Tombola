import { randomUUID } from 'node:crypto';
import type { ConfirmationDecision, IdeaProfile } from '../contracts/intake.ts';
import { cloneProfile, nowIso, refreshUnknowns, touchProfile } from '../contracts/profile.ts';
import { incorporateFounderAnswers } from './merge-answers.ts';
import { createPlayback } from './playback.ts';

export interface ConfirmationResult {
  profile: IdeaProfile;
  warnings: string[];
}

export function applyConfirmationDecision(inputProfile: IdeaProfile, decision: ConfirmationDecision): ConfirmationResult {
  let profile = cloneProfile(inputProfile);
  const warnings: string[] = [];

  if (decision.type === 'confirm') {
    profile.status = 'confirmed';
    profile.confirmation.confirmed_by_user = true;
    profile.confirmation.confirmed_at = nowIso();
    profile.confirmation.playback = profile.confirmation.playback ?? createPlayback(profile);
    refreshUnknowns(profile);
    touchProfile(profile);
    return { profile, warnings };
  }

  const correction = {
    id: `correction_${randomUUID()}`,
    field: decision.field,
    text: decision.correction,
    created_at: nowIso(),
  };
  profile.confirmation.confirmed_by_user = false;
  profile.confirmation.confirmed_at = null;
  profile.status = 'interviewing';

  if (decision.field !== 'general') {
    const merged = incorporateFounderAnswers(profile, [{
      field: decision.field,
      answer: decision.correction,
      question_id: correction.id,
    }], { source: 'founder_correction' });
    profile = merged.profile;
    warnings.push(...merged.warnings);
  } else {
    warnings.push('general correction recorded but not mapped to a structured field');
  }
  profile.confirmation.corrections.push(correction);

  refreshUnknowns(profile);
  touchProfile(profile);
  return { profile, warnings };
}
