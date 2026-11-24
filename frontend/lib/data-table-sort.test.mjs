import { test } from "node:test";
import assert from "node:assert/strict";
import { dataTableNumericColumn, sortDataTableRows } from "./data-table-sort.ts";

const rows = (values) => values.map((value, id) => ({ id, cells: [{ value }] }));
const values = (items) => items.map((item) => item.cells[0].value);

test("table sorting is stable and leaves missing values last in both directions", () => {
  const input = rows([2, null, 1, 2, ""]);
  assert.deepEqual(values(sortDataTableRows(input, 0, "ascending")), [1, 2, 2, null, ""]);
  assert.deepEqual(values(sortDataTableRows(input, 0, "descending")), [2, 2, 1, null, ""]);
  assert.deepEqual(sortDataTableRows(input, 0, "ascending").filter((row) => row.cells[0].value === 2).map((row) => row.id), [0, 3]);
});

test("matching currency and percent columns sort by their values", () => {
  const currency = rows(["$12.50", "$2", "$100"]);
  const percent = rows(["9%", "80%", "12%"]);
  assert.equal(dataTableNumericColumn(currency, 0), true);
  assert.equal(dataTableNumericColumn(percent, 0), true);
  assert.deepEqual(values(sortDataTableRows(currency, 0, "ascending")), ["$2", "$12.50", "$100"]);
  assert.deepEqual(values(sortDataTableRows(percent, 0, "descending")), ["80%", "12%", "9%"]);
});

test("unlike units remain text instead of being converted", () => {
  const input = rows(["10 ms", "2 s", "5 ms"]);
  assert.equal(dataTableNumericColumn(input, 0), false);
  assert.deepEqual(values(sortDataTableRows(input, 0, "ascending")), ["2 s", "5 ms", "10 ms"]);
});
