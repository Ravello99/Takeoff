import test from "node:test";
import assert from "node:assert/strict";
import { studDepthIn, metalStudSize, fixStudText, setStockStuds } from "../src/lib/studSize.js";

test("wood names and metric become steel studs", () => {
  assert.equal(metalStudSize("2x4"), '3-5/8"');
  assert.equal(metalStudSize('2" x 6"'), '6"');
  assert.equal(metalStudSize("2 X 3"), '2-1/2"');
  assert.equal(metalStudSize("92mm"), '3-5/8"');
  assert.equal(metalStudSize("3 5/8"), '3-5/8"');
  assert.equal(metalStudSize('4"'), '4"');
  assert.equal(studDepthIn("nonsense"), null);
});
test("text rewrite leaves wood and tiles alone", () => {
  assert.equal(fixStudText('2" x 4" metal studs @ 16" o.c.'), '3-5/8" metal studs @ 16" o.c.');
  assert.equal(fixStudText("2x6 steel studs, 5/8 type X"), '6" steel studs, 5/8 type X');
  assert.equal(fixStudText("2x4 wood studs"), "2x4 wood studs");
  assert.equal(fixStudText("2x4 ceiling tile"), "2x4 ceiling tile");
});
test("snaps to what the library stocks", () => {
  setStockStuds([{ name: 'Steel stud 3-5/8" 20ga' }, { product: "Steel stud", size: '6"' }, { name: 'Track 3-5/8"' }]);
  assert.equal(metalStudSize('4"'), '3-5/8"');
  assert.equal(metalStudSize("2x8"), '6"');
  assert.equal(metalStudSize("2x3"), '3-5/8"');
  setStockStuds([]);
});
import { fixAssemblyStuds } from "../src/lib/studSize.js";
test("fixes an assembly's description and framing names", () => {
  const c = { spec: { description: '2" x 4" metal studs @ 16" o.c., 5/8" type X' }, materials: [{ name: 'Stud 2" x 4" 25ga', per: 1 }, { name: "Gypsum board 5/8\" type X, 4×12" }] };
  const f = fixAssemblyStuds(c);
  assert.equal(f.spec.description, '3-5/8" metal studs @ 16" o.c., 5/8" type X');
  assert.equal(f.materials[0].name, 'Stud 3-5/8" 25ga');
  assert.equal(f.materials[1], c.materials[1]);
  assert.equal(fixAssemblyStuds(f), f);
});
