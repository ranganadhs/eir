import { describe, expect, it } from "vite-plus/test";

import { suggestRepositories } from "./taskWorkspaces.ts";

const api = { source: "https://example.com/shop/storefront-api.git", name: "storefront-api" };
const web = { source: "https://example.com/shop/storefront-web.git", name: "storefront-web" };
const blog = { source: "https://example.com/me/blog.git", name: "blog" };
const known = [api, web, blog];

describe("suggestRepositories", () => {
  it("takes a repository named in full over ones that only share a word", () => {
    expect(
      suggestRepositories({ text: "Fix timeout in storefront-api", known, earlier: [] }),
    ).toEqual([api]);
    expect(
      suggestRepositories({ text: "Storefront checkout is slow", known, earlier: [] }),
    ).toEqual([api, web]);
  });

  it("learns from similar earlier tasks, and suggests nothing when unsure", () => {
    const earlier = [{ title: "Fix checkout timeout", sources: [web.source] }];
    expect(suggestRepositories({ text: "Checkout timeout again", known, earlier })).toEqual([web]);
    expect(suggestRepositories({ text: "Book flights", known, earlier })).toEqual([]);
  });
});
