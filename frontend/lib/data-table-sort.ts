export type DataTableValue = string | number | null | undefined;

export type SortableDataTableRow = {
  cells: { value: DataTableValue }[];
};

export type DataTableSortDirection = "ascending" | "descending";

const NUMBER = /^([+-]?)\s*([$€£¥₹]?)\s*(\d[\d,]*(?:\.\d+)?)\s*(%|[kKmMbB]|ms|s|h|x)?$/;
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

function missing(value: DataTableValue): boolean {
  return value === null || value === undefined || (typeof value === "number" ? !Number.isFinite(value) : value.trim() === "");
}

function numeric(value: DataTableValue): { number: number; unit: string } | null {
  if (typeof value === "number") return Number.isFinite(value) ? { number: value, unit: "" } : null;
  if (value === null || value === undefined) return null;
  const match = value.trim().match(NUMBER);
  if (!match) return null;
  const number = Number(`${match[1]}${match[3].replaceAll(",", "")}`);
  return Number.isFinite(number) ? { number, unit: `${match[2]}${match[4]?.toLowerCase() ?? ""}` } : null;
}

export function dataTableNumericColumn(rows: SortableDataTableRow[], column: number): boolean {
  const values = rows.map((row) => row.cells[column]?.value).filter((value) => !missing(value));
  if (values.length === 0) return false;
  const parsed = values.map(numeric);
  if (parsed.some((value) => value === null)) return false;
  const unit = parsed[0]!.unit;
  return parsed.every((value) => value!.unit === unit);
}

export function sortDataTableRows<T extends SortableDataTableRow>(rows: T[], column: number, direction: DataTableSortDirection, numericColumn = dataTableNumericColumn(rows, column)): T[] {
  return rows
    .map((row, index) => ({ row, index }))
    .sort((a, b) => {
      const left = a.row.cells[column]?.value;
      const right = b.row.cells[column]?.value;
      const leftMissing = missing(left);
      const rightMissing = missing(right);
      if (leftMissing || rightMissing) {
        if (leftMissing && rightMissing) return a.index - b.index;
        return leftMissing ? 1 : -1;
      }
      const order = numericColumn
        ? numeric(left)!.number - numeric(right)!.number
        : collator.compare(String(left), String(right));
      if (order === 0) return a.index - b.index;
      return direction === "ascending" ? order : -order;
    })
    .map(({ row }) => row);
}
