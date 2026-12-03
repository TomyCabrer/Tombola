const text = value => typeof value === 'string' && value.trim();
export function confirmedInputs(profile) {
  if (profile?.schema_version !== 'idea-profile/v1' || !text(profile.id) ||
      profile.status !== 'confirmed' || profile.confirmation?.confirmed_by_user !== true ||
      !text(profile.confirmation.confirmed_at) || !Number.isFinite(Date.parse(profile.confirmation.confirmed_at))) {
    throw new Error('Expected an explicitly confirmed idea-profile/v1 with its ID and confirmation timestamp.');
  }

  const anchors = [];
  function add(id, field, value, kind = 'profile_context') {
    const box = profile.fields?.[field];
    if (box?.status !== 'known' || !text(value)) return;
    // The last provenance entry describes the current field value in Devin's merge contract.
    const provenance = Array.isArray(box.provenance) ? box.provenance : [];
    const source = provenance.at(-1);
    let references;
    if (['founder_answer', 'founder_correction'].includes(source?.source)) {
      // source_ref is optional in Devin’s contract. The pointer resolves against
      // the retained confirmed profile revision, even without an answer ID.
      references = [text(source.source_ref) || '#/fields/'+field+'/provenance/'+(provenance.length-1)];
    } else if (['website_evidence', 'deterministic_fallback'].includes(source?.source)) {
      references = Array.isArray(source.evidence_ids) ? source.evidence_ids.filter(text) : [];
    }
    if (!references?.length) return;
    anchors.push({id, field, text: value.trim(), source: source.source, references, kind});
  }
  const subject = {};
  add('name', 'name', profile.fields?.name?.value);
  if (anchors.length) subject.name = anchors.pop();
  if (typeof profile.website_url === 'string' && URL.canParse(profile.website_url)) {
    const url = new URL(profile.website_url);
    if (['https:', 'http:'].includes(url.protocol)) subject.website_origin = url.origin;
  }
  for (const field of ['solution', 'one_liner', 'problem', 'current_alternative']) {
    add(field, field, profile.fields?.[field]?.value);
  }
  const customer = profile.fields?.target_customer?.value;
  add('audience', 'target_customer', customer?.description || customer?.segment);
  if (Array.isArray(customer?.geography)) customer.geography.forEach((g,i) => add('geo_'+i, 'target_customer', g));
  const names = profile.fields?.competitor_hypotheses?.value;
  if (Array.isArray(names)) names.forEach((name,i) => add('candidate_'+i, 'competitor_hypotheses', name, 'hypothesis'));
  if (!anchors.some(a => ['solution', 'one_liner', 'problem'].includes(a.id))) {
    throw new Error('No known, attributed solution, one_liner or problem to research.');
  }
  return {profile_id:profile.id, confirmed_at:profile.confirmation.confirmed_at, subject, anchors};
}
