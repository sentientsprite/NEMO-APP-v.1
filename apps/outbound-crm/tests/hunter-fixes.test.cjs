const assert = require("node:assert/strict");
const { test } = require("node:test");
require("./load-app.cjs");

const { cityHintFromAddressOrQuery } = require("../lib/custom-search.ts");
const { locationFromAddress } = require("../lib/lead-location.ts");
const { listServicePackageGaps } = require("../lib/weak-presence.ts");
const { buildPreCallGaps } = require("../lib/lead-profile.ts");
const { hunterPitchFromLead } = require("../lib/lead-ux.ts");

test("city parsing skips the trailing country", () => {
  const address = "7034 W, 7034 Copperhill Dr, West Valley City, UT 84128, USA";
  assert.deepEqual(locationFromAddress(address), { city: "West Valley City", state: "UT" });
  assert.equal(cityHintFromAddressOrQuery(address, null), "West Valley City");
  assert.equal(cityHintFromAddressOrQuery("1 Main St, Murray, UT 84107", null), "Murray");
  assert.equal(cityHintFromAddressOrQuery(null, "electrician West Valley City UT"), "West Valley City");
  assert.equal(cityHintFromAddressOrQuery("UT 84107, USA", "roofing contractor Sandy UT"), "Sandy");
  assert.equal(cityHintFromAddressOrQuery(null, null), "Salt Lake City");
});

test("only generic listing types suggest a category fix", () => {
  const has = (types) => listServicePackageGaps({ types }, null).some((p) => p.id === "gbp_category_fix");
  for (const t of ["electrician", "plumber", "roofing_contractor", "painter", "general_contractor", "locksmith"]) {
    assert.equal(has([t, "establishment", "point_of_interest"]), false, t);
    assert.equal(buildPreCallGaps({ types: [t, "establishment"] }, {}).some((g) => g.id === "generic_types"), false);
  }
  assert.equal(has(["establishment", "point_of_interest"]), true);
  assert.equal(has([]), false);

  const pitch = hunterPitchFromLead({
    source: "hunter_weak_presence",
    notes: null,
    profile: { types: ["electrician", "establishment"], service_packages: ["gbp_category_fix", "gbp_management"] },
  });
  assert.equal(pitch, "gbp_management");
});
