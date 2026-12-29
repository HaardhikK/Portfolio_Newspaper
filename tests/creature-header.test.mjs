import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../js/creature-engine.js', import.meta.url), 'utf8');
const pigment = source.slice(source.indexOf('  function pigment('), source.indexOf('  function bodyWave('));

test('desktop color fades continuously across the masthead boundary', () => {
  const gradients = [];
  const brush = {
    createLinearGradient(...coords) { gradients.push(coords); return { addColorStop() {} }; },
    fillRect() {}
  };
  vm.runInNewContext(`${pigment}\npigment("rgb(255,77,134)")`, {
    mobileLayout: { matches: false }, settings: { headerHeight: 80 },
    width: 1200, height: 800, paperLeft: 200, paperRight: 1000,
    document: { createElement: () => ({ getContext: () => brush }) },
    ctx: { createPattern: () => ({ setTransform() {} }) },
    DOMMatrix: class { scale() {} }
  });
  const [, start, , end] = gradients[1];
  assert(start * 4 < 80 && end * 4 > 80);
});

test('mobile ink stays uniform through the header', () => {
  assert.equal(vm.runInNewContext(`${pigment}\npigment("gray")`, { mobileLayout: { matches: true } }), 'gray');
});
