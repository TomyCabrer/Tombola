import { objectives as definitions } from './objectives.mjs';
import { permitted, renderQuery, queryKey } from './query-language.mjs';
import { readFileSync } from 'node:fs';

const schema = JSON.parse(readFileSync(new URL('./contracts.schema.json',import.meta.url),'utf8'));

// Implements the keywords used in this checked-in JSON Schema. External consumers
// can validate the same document using a standard draft 2020-12 validator.
function visit(rule,value,path) {
  function fail(reason) { throw new Error(path+' '+reason); }
  if (rule.$ref) return visit(schema.$defs[rule.$ref.split('/').at(-1)],value,path);
  if ('const' in rule && value !== rule.const) fail('does not match the constant');
  if (rule.enum && !rule.enum.includes(value)) fail('is outside the enumeration');
  switch (rule.type) {
    case 'object':
      if (!value || typeof value !== 'object' || Array.isArray(value)) fail('must be an object');
      for (const k of rule.required) if (!Object.hasOwn(value,k)) fail('is missing '+k);
      for (const [k,v] of Object.entries(value)) {
        if (!Object.hasOwn(rule.properties,k)) fail('has unexpected property '+k);
        visit(rule.properties[k],v,path+'.'+k);
      }
      break;
    case 'array':
      if (!Array.isArray(value) || value.length < rule.minItems || value.length > (rule.maxItems ?? Infinity)) fail('has invalid array length');
      if (rule.uniqueItems && new Set(value).size !== value.length) fail('requires unique entries');
      value.forEach((v,i)=>visit(rule.items,v,path+'['+i+']'));
      break;
    case 'integer':
      if (!Number.isInteger(value) || value < rule.minimum || value > rule.maximum) fail('is outside the integer range');
      break;
    case 'string':
      if (typeof value !== 'string' || value.length < (rule.minLength ?? 0) || rule.pattern && !new RegExp(rule.pattern,'u').test(value)) fail('requires a valid string');
      break;
  }
}

export function assertContract(name,value) {
  if (!Object.hasOwn(schema.$defs,name)) throw new Error('Unknown contract '+name);
  visit(schema.$defs[name],value,name);
}

export function validateBundle(bundle) {
  assertContract('KeenableInputBundle',bundle);
  const {plan,queries} = bundle;
  const {budget} = plan;
  if (queries.length > budget.max_searches-budget.reserved_followups) throw new Error('Follow-up reserve exceeded.');
  const anchors = new Set(plan.anchors.map(a=>a.id));
  const families = new Set(queries.map(q=>q.family));
  const objectives = new Set(plan.objectives.map(o=>o.family));
  const coverage = new Set(plan.coverage.criteria.map(c=>c.family));
  if (families.size !== 6 || objectives.size !== 6 || coverage.size !== 6 ||
      new Set(plan.coverage.criteria.map(c=>c.metric)).size !== 6 ||
      plan.objectives.some((o,i)=>o.priority !== i+1) || anchors.size !== plan.anchors.length) {
    throw new Error('Invalid family coverage, objective order or anchor IDs.');
  }
  if (new Set(queries.map(q=>queryKey(q.search.query))).size !== queries.length ||
      new Set(queries.map(q=>q.id)).size !== queries.length) throw new Error('Duplicate query text or ID.');
  const byId = Object.fromEntries(plan.anchors.map(a=>[a.id,a]));
  for (const [i,q] of queries.entries()) {
    const def = definitions.find(o=>o.family === q.family);
    if (!permitted(q.family,q.anchor_ids,byId) ||
        !def.intents.some(intent=>renderQuery(byId,q.anchor_ids,intent) === q.search.query)) {
      throw new Error('Search cannot be reproduced from its attributed fields for '+q.id);
    }
    if (q.priority !== i+1 || q.search.max_results !== budget.results_per_search ||
        q.anchor_ids.some(id=>!anchors.has(id))) throw new Error('Invalid query order, budget or anchor for '+q.id);
  }
  // JSON object member order is insignificant. A plan ID is an opaque producer
  // revision reference; structural validation does not require byte-identical serialization.
}
