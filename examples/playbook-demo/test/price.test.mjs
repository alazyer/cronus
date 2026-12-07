import test from 'node:test'
import assert from 'node:assert/strict'
import { parsePriceCents } from '../src/price.mjs'

test('AC1: converts non-negative decimals accurately without float drift', () => {
  assert.equal(parsePriceCents('0'), 0)
  assert.equal(parsePriceCents('12.34'), 1234)
  assert.equal(parsePriceCents('19.9'), 1990)
  assert.equal(parsePriceCents('19.99'), 1999)
})

test('AC2: rejects negative, malformed, or >2 decimal inputs', () => {
  assert.throws(() => parsePriceCents('-5.00'), RangeError)
  assert.throws(() => parsePriceCents('abc'), RangeError)
  assert.throws(() => parsePriceCents('1.234'), RangeError)
  assert.throws(() => parsePriceCents(''), RangeError)
})
