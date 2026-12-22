import assert from 'node:assert/strict';
import test from 'node:test';
import { alignedReturns, dateDay, optionValue, prepareHoldings, requiredRises, simulateGoal, valueAtUnderlyingPrice } from '../src/lib/nav-goal.ts';

const position = {
  id: 'one', symbol: 'TEST', expiry: '2026-12-18', type: 'call', strike: 100, quantity: 1, premium: 10,
};
const today = '2026-01-02';
const years = (dateDay(position.expiry) - dateDay(today)) / 365;
const bid = optionValue('call', 100, 100, years, 0.3);

test('calibrates the observed bid and solves a single-underlying goal', () => {
  const holdings = prepareHoldings([{ position, spot: 100, bid }], today);
  assert.ok(Math.abs(holdings[0].bidVol - 0.3) < 1e-6);
  const scenario = requiredRises(holdings, 3000, today)[0];
  const required = scenario.required;
  assert.ok(required > 100);
  assert.ok(Math.abs(optionValue('call', required, 100, years, holdings[0].bidVol) * 100 - 3000) < 1e-6);
  assert.ok(Math.abs(scenario.contracts[0].requiredBid - 30) < 1e-6);
});

test('rejects expired or uncalibratable quotes and invalid historical data', () => {
  assert.throws(() => prepareHoldings([{ position, spot: 100, bid }], '2027-01-01'), /expiry/);
  assert.throws(() => prepareHoldings([{ position, spot: 120, bid: 1 }], today), /calibrated/);
  assert.throws(() => alignedReturns(['TEST'], { TEST: [{ date: '2026-01-01', close: 10 }] }), /60 aligned/);
});

test('holds other underlyings constant and cannot reach a higher goal by raising a put-only stock', () => {
  const put = { ...position, id: 'two', symbol: 'OTHER', type: 'put' };
  const putBid = optionValue('put', 100, 100, years, 0.3);
  const holdings = prepareHoldings([{ position, spot: 100, bid }, { position: put, spot: 100, bid: putBid }], today);
  const rows = requiredRises(holdings, 4000, today);
  assert.equal(rows[1].required, null);
  assert.ok(Math.abs(rows[0].contracts[0].requiredBid * 100 + putBid * 100 - 4000) < 1e-6);
});

test('analyst price scenario reprices only the selected underlying and preserves other bids', () => {
  const put = { ...position, id: 'two', symbol: 'OTHER', type: 'put' };
  const holdings = prepareHoldings([{ position, spot: 100, bid }, { position: put, spot: 100, bid }], today);
  const expected = (optionValue('call', 120, 100, years, holdings[0].bidVol) + bid) * 100;
  assert.ok(Math.abs(valueAtUnderlyingPrice(holdings, 'TEST', 120, today) - expected) < 1e-6);
  assert.throws(() => valueAtUnderlyingPrice(holdings, 'TEST', 0, today), /valid underlying/);
  assert.throws(() => valueAtUnderlyingPrice(holdings, 'UNKNOWN', 120, today), /valid underlying/);
});

test('aligns histories and skips missing multi-day gaps', () => {
  const rows = Array.from({ length: 75 }, (_, index) => ({
    date: new Date(Date.UTC(2025, 0, index + 1)).toISOString(), close: 100 + index,
  }));
  const result = alignedReturns(['A', 'B'], { A: rows, B: rows.slice(2) });
  assert.equal(result.length, 72);
  assert.equal(result[0].length, 2);
  assert.ok(result[0][0] > 0);
});

test('simulates both return assumptions and retains expired value as cash', () => {
  const holdings = prepareHoldings([{ position, spot: 100, bid }], today);
  const result = simulateGoal(holdings, Array.from({ length: 60 }, () => [0.004]), 3000, today);
  assert.deepEqual(result.map((row) => row.zero), [0, 0, 0]);
  assert.deepEqual(result.map((row) => row.historical), [1, 1, 1]);
});

test('counts a target already reached on year end for every horizon', () => {
  const endToday = '2026-12-31';
  const later = { ...position, expiry: '2028-12-15' };
  const laterYears = (dateDay(later.expiry) - dateDay(endToday)) / 365;
  const laterBid = optionValue('call', 100, 100, laterYears, 0.3);
  const holdings = prepareHoldings([{ position: later, spot: 100, bid: laterBid }], endToday);
  const result = simulateGoal(holdings, Array.from({ length: 60 }, () => [0]), 100, endToday);
  assert.deepEqual(result.map((row) => row.zero), [1, 1, 1]);
});

test('preserves cross-symbol daily dependence when resampling', () => {
  const second = { ...position, id: 'two' };
  const sameSymbol = prepareHoldings([{ position, spot: 100, bid }, { position: second, spot: 100, bid }], today);
  const otherSymbol = prepareHoldings([{ position, spot: 100, bid }, {
    position: { ...second, symbol: 'OTHER' }, spot: 100, bid,
  }], today);
  const values = Array.from({ length: 60 }, (_, index) => index % 2 ? 0.02 : -0.02);
  const a = simulateGoal(sameSymbol, values.map((value) => [value]), 5000, today, 7);
  const b = simulateGoal(otherSymbol, values.map((value) => [value, value]), 5000, today, 7);
  assert.deepEqual(a, b);
});
