import assert from 'node:assert/strict';
import test from 'node:test';
import { bidValuation, calculatePosition, findContract, isPosition, validBid } from '../src/lib/leaps.ts';

const position = {
  id: 'one',
  symbol: 'TEST',
  expiry: '2028-01-21',
  type: 'call',
  strike: 100,
  quantity: 2,
  premium: 12,
};

test('calculates long call and put expiry outcomes per standard contract', () => {
  assert.deepEqual(calculatePosition(position, 125), { cost: 2400, breakeven: 112, expiryPnl: 2600 });
  assert.equal(calculatePosition(position, 90).expiryPnl, -2400);
  assert.deepEqual(calculatePosition({ ...position, type: 'put' }, 80), {
    cost: 2400, breakeven: 88, expiryPnl: 1600,
  });
});

test('values at bid and rejects missing, crossed or zero quotes', () => {
  assert.deepEqual(bidValuation(position, 15), { value: 3000, pnl: 600, pnlPercent: 25 });
  assert.equal(validBid({ bid: 0, ask: 2 }), null);
  assert.equal(validBid({ bid: 3, ask: 2 }), null);
  assert.equal(validBid({ bid: 1, ask: null }), null);
  assert.equal(validBid({ bid: 1, ask: 2 }), 1);
});

test('rejects ambiguous strikes and invalid saved positions', () => {
  assert.equal(findContract([{ strike: 100 }, { strike: 100 }], 100), null);
  assert.equal(findContract([{ strike: 100 }, { strike: 105 }], 100).strike, 100);
  assert.equal(isPosition(position), true);
  assert.equal(isPosition({ ...position, quantity: 1.5 }), false);
  assert.equal(isPosition({ ...position, premium: 0 }), false);
});
