import { inspectReturn, host, key } from './returns.mjs';
import { normalizeEvidence } from './evidence.mjs';

const distinct = values => [...new Set(values)];
function group(rows, by) {
  const groups = new Map();
  for (const row of rows) {
    const k = by(row);
    if (!groups.has(k)) groups.set(k,[]);
    groups.get(k).push(row);
  }
  return groups;
}
const refs = rows => ({sources:distinct(rows.map(e=>e.source)),evidence_ids:rows.map(e=>e.id)});

function contested(items) {
  const conflicts = [];
  const withheld = new Set();
  for (const family of ['pricing','market']) {
    const comparable = items.filter(e=>e.family === family && (family !== 'pricing' || e.data.amount !== null));
    const groups = group(comparable,e=>{
      const d = e.data;
      // Compare only like-for-like observations. A changed price may need effective dates.
      const dims = family === 'pricing' ? [host(d.vendor_url),d.tier,d.currency,d.period,d.unit]
        : [d.study,d.metric,d.year,d.geography,d.category,d.currency,d.unit];
      return JSON.stringify(dims.map(v=>key(String(v ?? ''))));
    });
    for (const rows of groups.values()) {
      if (new Set(rows.map(e=>e.data.amount ?? e.data.value)).size < 2) continue;
      for (const row of rows) withheld.add(row.id);
      conflicts.push({family,claim:family === 'pricing' ? 'Different amounts for the same vendor and pricing dimensions'
        : 'Different figures for the same study, metric, year and scope',...refs(rows)});
    }
  }
  return {conflicts,withheld};
}

export function buildMarketReport(bundle,capture) {
  const ledger = inspectReturn(bundle,capture);
  const evidence = normalizeEvidence(capture.observations,ledger,bundle.plan.subject);
  const {items} = evidence;
  const {conflicts,withheld} = contested(items);
  const discovery = items.filter(e=>['direct','indirect'].includes(e.family) && e.data.vendor_url);
  const vendors = group(discovery,e=>host(e.data.vendor_url));
  const priceRows = items.filter(e=>e.family === 'pricing' && !withheld.has(e.id));
  const priced = new Map();
  const competitors = [];
  for (const [domain,rows] of vendors) {
    const prices = priceRows.filter(e=>host(e.data.vendor_url) === domain);
    for (const e of prices) if (e.data.amount !== null) priced.set(domain,e);
    const tiers = [];
    for (const related of group(prices,e=>JSON.stringify([e.data.tier,e.data.amount,e.data.currency,e.data.period,e.data.unit])).values()) {
      const {tier,amount,currency,period,unit} = related[0].data;
      tiers.push({name:tier,amount,currency,billing_period:period,unit,...refs(related)});
    }
    const first = rows[0].data;
    competitors.push({name:first.vendor,url:first.vendor_url,positioning:first.positioning ?? first.workflow,
      relationship:distinct(rows.map(e=>e.family)),pricing:{model:null,tiers},...refs([...rows,...prices])});
  }
  const geographies = bundle.plan.anchors.filter(a=>a.id.startsWith('geo_')).map(a=>key(a.text));
  const markets = items.filter(e=>e.family === 'market' && !withheld.has(e.id));
  const eligibleMarket = e=>e.data.original && e.data.scope === 'matched' &&
    (!geographies.length || geographies.includes(key(e.data.geography)));
  const market_size = markets.map(e=>({...e.data,qualifies_for_coverage:eligibleMarket(e),source:e.source,evidence_id:e.id}));
  const substitutes = items.filter(e=>e.family === 'indirect');
  const demand = items.filter(e=>e.family === 'demand' && ['transaction','survey'].includes(e.data.basis));
  const category = items.filter(e=>e.family === 'category');
  // Count at most one category source across aliases, same-host pages and verbatim syndication.
  const countsByTerm = [...group(category,e=>key(e.data.term)).values()].map(independentPublishers);
  const categoryKeys = countsByTerm.sort((a,b)=>b.length-a.length)[0] ?? [];
  const buckets = {
    distinct_verified_competitors:[...vendors.keys()],
    competitors_with_observed_price:[...priced.keys()],
    documented_substitutes:distinct(substitutes.map(e=>key(e.data.substitute))),
    scoped_market_estimates:distinct(markets.filter(eligibleMarket).map(e=>key(e.data.study))),
    buyer_payment_observations:distinct(demand.map(e=>key(e.data.buyer_or_study))),
    independent_category_sources:categoryKeys
  };
  const criteria = bundle.plan.coverage.criteria.map(c=>{
    const counted_keys = buckets[c.metric];
    return {metric:c.metric,minimum:c.minimum,distinct_by:c.distinct_by,count:counted_keys.length,
      met:counted_keys.length >= c.minimum,counted_keys};
  });
  const met = criteria.every(c=>c.met);
  const {usage} = ledger;
  const status = met ? 'coverage_met' : (!usage.remaining_searches && !usage.remaining_fetches ? 'budget_exhausted' : 'incomplete');
  return {schema_version:'research-output/v1',plan_id:bundle.plan_id,bundle_sha256:capture.bundle_sha256,
    profile_id:bundle.plan.profile_id,evidence,coverage:{status,met,criteria,usage},
    market_report:{status:'draft',competitors,market_size,
      signals:items.filter(e=>['indirect','demand','category'].includes(e.family)).map(e=>({
        family:e.family,claim:e.excerpt,source:e.source,evidence_id:e.id})),conflicts,coverage_met:met}};
}

function independentPublishers(items) {
  const components = [];
  for (const item of items) {
    const keys = new Set(['publisher:'+key(item.publisher),'host:'+host(item.source),'quote:'+key(item.excerpt)]);
    for (let i=components.length-1;i>=0;i--) {
      if ([...components[i]].some(k=>keys.has(k))) {
        for (const k of components[i]) keys.add(k);
        components.splice(i,1);
      }
    }
    components.push(keys);
  }
  return components.map(set=>[...set].filter(k=>k.startsWith('publisher:')).sort()[0].slice(10));
}
