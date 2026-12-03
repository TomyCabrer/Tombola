export const literal = s => s.normalize('NFKC').replace(/[^\p{L}\p{M}\p{N}\s+#.-]/gu, ' ')
  .replace(/\s+/gu, ' ').trim().split(' ').filter(token => token.length <= 160).slice(0,14).join(' ').replace(/[.]+$/u,'');

export function permitted(family, ids, anchor) {
  if (!Array.isArray(ids) || !ids.length || ids.length > 3 || new Set(ids).size !== ids.length ||
      ids.some(id => typeof id !== 'string' || !Object.hasOwn(anchor,id))) return false;
  const topic = ids.some(id=>['solution','one_liner','problem'].includes(id));
  if (ids.some(id=>id.startsWith('candidate_'))) return ['direct','pricing'].includes(family);
  if (ids.includes('current_alternative') && !['indirect','demand','pricing'].includes(family)) return false;
  return topic || ids.includes('current_alternative');
}

export function renderQuery(anchors, ids, intent) {
  const terms = [...new Set(ids.map(id=>literal(anchors[id].text)))];
  return [...terms,intent].join(' ');
}
export const queryKey = s => (s.normalize('NFKC').toLowerCase().match(/[\p{L}\p{M}\p{N}+#]+/gu) ?? []).sort().join(' ');
