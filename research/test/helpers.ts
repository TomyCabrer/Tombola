import type { KeenableLike } from "../src/session";

type SearchResult = Awaited<ReturnType<KeenableLike["search"]>>["results"][number];
type FetchResult = Awaited<ReturnType<KeenableLike["fetch"]>>["results"][number];

/** A Keenable stand-in that serves canned results and records every call. */
export class FakeKeenable implements KeenableLike {
  readonly searchCalls: Array<{ query: string; options: unknown }> = [];
  readonly fetchCalls: Array<{ urls: string[]; options: unknown }> = [];

  constructor(
    private readonly searchResults: (query: string) => SearchResult[] = () => [],
    /** `options` are the fetch options of the call, so a test can serve a different copy per kind of read. */
    private readonly page: (url: string, options?: unknown) => Omit<FetchResult, "url"> & { url?: string } = () => ({ content: "answer" }),
  ) {}

  async search(query: string, options?: unknown) {
    this.searchCalls.push({ query, options });
    return { results: this.searchResults(query) };
  }

  async fetch(urls: string[], options?: unknown) {
    this.fetchCalls.push({ urls, options });
    return { results: urls.map((url) => ({ url, title: `Title of ${url}`, ...this.page(url, options) })) };
  }
}

export const hit = (url: string, title = "A page", snippet = "snippet"): SearchResult => ({ title, url, snippet });
