export function renderBrief(bundle) {
  const {plan,queries} = bundle;
  const {budget} = plan;
  const lines = [
    '# Research brief', '', 'Confirmed profile ' + plan.profile_id + ' · Plan ' + bundle.plan_id, '',
    '## Research scope', ''
  ];
  const identity = [plan.subject.name?.text,plan.subject.website_origin].filter(Boolean).join(' · ');
  if (identity) lines.push('Exclude the founder’s own offering from competitor counts: '+identity+'.','');
  for (const a of plan.anchors) {
    lines.push(`- **${a.id}** · ${a.text} (${a.kind === 'hypothesis' ? 'candidate to verify, ' : ''}${a.source}, ${a.references.join(', ')})`);
  }
  lines.push('', '## Search order', '',
    `Run up to ${budget.max_searches} searches, with ${budget.reserved_followups} reserved for follow-ups. Take up to ${budget.results_per_search} results per search and fetch at most ${budget.max_fetches} pages in total.`,
    '', plan.execution.followup_policy, '', plan.execution.exhaustion_policy, '', plan.source_rule);
  for (const q of queries) {
    lines.push('', `### ${q.priority}. ${q.search.query}`, '', q.purpose, '',
      plan.objectives.find(o=>o.family === q.family).extraction, '',
      `Record results under ${q.id}. Profile anchors: ${q.anchor_ids.join(', ')}.`);
  }
  lines.push('', '## When coverage is sufficient', '', 'Stop when every threshold below is met or no permitted action remains.', '');
  for (const c of plan.coverage.criteria) lines.push(`- **${c.minimum} × ${c.distinct_by.replaceAll('_',' ')}** · ${c.qualifies}`);
  return lines.join('\n')+'\n';
}
