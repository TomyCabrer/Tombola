import { readFile } from 'node:fs/promises';

export const root = new URL('./', import.meta.url);
export const json = async path => JSON.parse(await readFile(path, 'utf8'));
export const sites = await json(new URL('fixtures/sites.json', root));
export const transport = await json(new URL('fixtures/transport.json', root));
export const golden = id => json(new URL(`golden/${id}.json`, root));

export async function pages(id) {
  const site = sites[id];
  const result = {};
  for (const [route, filename] of Object.entries(site.pages)) {
    let html = await readFile(new URL(`fixtures/${id}/${filename}`, root), 'utf8');
    if (site.expansion && route === '/') {
      const { marker, repeat, count, maxBytes } = site.expansion;
      html = Buffer.from(html.replace(marker, repeat.repeat(count))).subarray(0, maxBytes).toString();
    }
    result[route] = html;
  }
  return result;
}

export const normalize = value => String(value ?? '').normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ').trim();
export const visible = html => normalize(html.replace(/<!--[\s\S]*?-->/g, ' ').replace(/<[^>]*>/g, ' '));
