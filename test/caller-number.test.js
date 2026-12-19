"use strict";
// The call desk's "Answer by itself" mode asks the caller for their number out loud: public/caller-number.js.
const test = require("node:test");
const assert = require("node:assert/strict");
const n = require("../public/caller-number");

test("numbers come out of digits, Devanagari digits and spoken words", () => {
  assert.equal(n.parse("९८१२३४५६७८"), "9812345678");
  assert.equal(n.parse("98 123 45678"), "9812345678");
  assert.equal(n.parse("+977 9812345678"), "9812345678");
  assert.equal(n.parse("मेरो नम्बर नौ आठ एक दुई तीन चार पाँच छ सात आठ हो"), "9812345678");
  assert.equal(n.parse("nine eight double one two three four five six seven"), "9811234567");
  assert.equal(n.parse("mero number nau aath ek dui tin char panch chha saat aath"), "9812345678");
});

test("a trailing छ (is) is not read as a six", () => {
  assert.equal(n.parse("मेरो नम्बर ९८१२३४५६७८ छ"), "9812345678");
});

test("anything that isn't one Nepali mobile number is refused", () => {
  for (const t of ["", "Traffic Chowk", "9812 34", "01234567890", "8812345678", "98123456789"]) assert.equal(n.parse(t), null, t);
});

test("the number is read back digit by digit, and yes or no is understood", () => {
  assert.equal(n.spell("9812345678", "ne"), "९ ८ १ २ ३ ४ ५ ६ ७ ८");
  assert.equal(n.spell("9812345678", "en"), "9 8 1 2 3 4 5 6 7 8");
  assert.equal(n.yesNo("हो, सही हो"), "yes");
  assert.equal(n.yesNo("yes"), "yes");
  assert.equal(n.yesNo("होइन"), "no");
  assert.equal(n.yesNo("hmm"), "");
});
