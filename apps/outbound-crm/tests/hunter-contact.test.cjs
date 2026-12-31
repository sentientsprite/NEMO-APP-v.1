const assert = require("node:assert/strict");
const { beforeEach, test } = require("node:test");

require("./load-app.cjs");
const { lookupPublicContact, bbbProfileFromResults, isBbbProfileUrl } = require("../lib/hunter-contact.ts");

const pages = {};
const searches = [];

globalThis.fetch = async (input) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  const html = pages[url.href] ?? pages[`${url.origin}${url.pathname}`] ?? pages[url.hostname];
  if (html == null) return new Response("missing", { status: 404 });
  return new Response(html, { status: 200, headers: { "content-type": "text/html" } });
};

beforeEach(() => {
  for (const key of Object.keys(pages)) delete pages[key];
  searches.length = 0;
});

const search = async (query) => {
  searches.push(query);
  return { items: [] };
};

test("found contact uses the named owner and a published direct phone", async () => {
  pages["https://zephyrine.example/"] = `
    <a href="/about">About us</a>
    <a href="/contact">Contact</a>
    <p>Family heating in Murray.</p>
  `;
  pages["https://zephyrine.example/about"] = `<p>Owner: Mira Chen</p><p>Direct phone: (801) 555-0191</p>`;
  pages["https://zephyrine.example/contact"] = `<p>Office (801) 555-0101</p>`;

  const contact = await lookupPublicContact({
    businessName: "Zephyrine Heating",
    listingPhone: "(801) 555-0101",
    website: "https://zephyrine.example/",
    city: "Murray",
    search,
  });

  assert.equal(contact.name, "Mira Chen");
  assert.equal(contact.role, "owner");
  assert.equal(contact.directPhone, "(801) 555-0191");
  assert.match(contact.sourceUrl, /zephyrine\.example\/about/);
});

test("missing contact falls back to no person", async () => {
  pages["https://zephyrine.example/"] = `<h1>Zephyrine Heating</h1><a href="tel:8015550101">Call</a><p>Family owned heating.</p>`;

  const contact = await lookupPublicContact({
    businessName: "Zephyrine Heating",
    listingPhone: "(801) 555-0101",
    website: "https://zephyrine.example/",
    city: "Murray",
    search,
  });

  assert.equal(contact, null);
});

test("BBB not found leaves the website result unchanged", async () => {
  pages["https://zephyrine.example/"] = `<p>Call the office at (801) 555-0101.</p>`;
  const contact = await lookupPublicContact({
    businessName: "Zephyrine Heating",
    listingPhone: "(801) 555-0101",
    website: "https://zephyrine.example/",
    city: "Murray",
    brandedLinks: ["https://directory.example.org/list"],
    search: async (query) => {
      searches.push(query);
      return { items: [{ link: "https://www.bbb.org/search?find_text=Zephyrine", title: "Search BBB" }] };
    },
  });

  assert.equal(contact, null);
  assert.equal(searches.some((q) => q.includes("site:bbb.org")), true);
  assert.equal(isBbbProfileUrl("https://www.bbb.org/search?find_text=Zephyrine"), false);
  assert.equal(
    bbbProfileFromResults(
      [{ link: "https://www.bbb.org/us/ut/murray/profile/heating/other-shop-123", title: "Other Shop" }],
      "Zephyrine Heating",
    ),
    null,
  );
});

test("BBB profile can name the marketing manager when the website does not", async () => {
  pages["https://zephyrine.example/"] = `<p>Welcome to Zephyrine Heating.</p>`;
  pages["https://www.bbb.org/us/ut/murray/profile/heating/zephyrine-heating-1166-123"] =
    `<p>Business Management</p><p>Luis Ortega, Marketing Manager</p>`;

  const contact = await lookupPublicContact({
    businessName: "Zephyrine Heating",
    listingPhone: "(801) 555-0101",
    website: "https://zephyrine.example/",
    city: "Murray",
    search: async () => ({
      items: [{
        link: "https://www.bbb.org/us/ut/murray/profile/heating/zephyrine-heating-1166-123",
        title: "Zephyrine Heating | BBB Business Profile",
      }],
    }),
  });

  assert.equal(contact.name, "Luis Ortega");
  assert.equal(contact.role, "marketing_manager");
  assert.equal(contact.directPhone, null);
});
