# Spec: Price Parser Bug Fix

- **AC1**: `parsePriceCents(input)` parses valid non-negative decimal USD strings (e.g. `"12.34"` -> `1234`, `"0"` -> `0`, `"19.9"` -> `1990`) without floating-point rounding drift.
- **AC2**: `parsePriceCents(input)` throws `RangeError` for negative amounts, `NaN`, non-numeric strings, or inputs with more than 2 decimal places.

## Human-Supplied Reproduction
Calling `parsePriceCents("19.99")` returns `1998` or fails to reject `"-5.00"`.
