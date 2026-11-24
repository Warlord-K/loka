"use client";

import { useMemo, useState } from "react";
import { CaretDown, CaretUp, CaretUpDown } from "@phosphor-icons/react";
import { cn } from "@/lib/utils";
import { dataTableNumericColumn, sortDataTableRows, type DataTableSortDirection, type DataTableValue } from "@/lib/data-table-sort";

export type WorldDataTableColumn = {
  label: string;
  numeric?: boolean;
};

export type WorldDataTableRow = {
  id: string | number;
  cells: { value: DataTableValue; text?: string }[];
};

type Sort = { column: number; direction: DataTableSortDirection } | null;

export function WorldDataTable({ ariaLabel, columns, rows, maxHeight }: { ariaLabel: string; columns: WorldDataTableColumn[]; rows: WorldDataTableRow[]; maxHeight?: string }) {
  const [sort, setSort] = useState<Sort>(null);
  const numeric = useMemo(() => columns.map((column, index) => column.numeric ?? dataTableNumericColumn(rows, index)), [columns, rows]);
  const shown = useMemo(() => sort ? sortDataTableRows(rows, sort.column, sort.direction, numeric[sort.column]) : rows, [numeric, rows, sort]);

  const changeSort = (column: number) => {
    setSort((current) => current?.column === column
      ? { column, direction: current.direction === "ascending" ? "descending" : "ascending" }
      : { column, direction: "ascending" });
  };

  return (
    <div role="region" aria-label={ariaLabel} tabIndex={0} className={cn("min-w-0 max-w-full overflow-auto rounded-lg border-2 border-w-line bg-w-paper outline-none [scrollbar-width:thin] focus-visible:ring-2 focus-visible:ring-w-teal focus-visible:ring-offset-2 focus-visible:ring-offset-w-card", maxHeight)}>
      <table className="min-w-full border-collapse text-left text-w-sm">
        <thead className="sticky top-0 z-[1]">
          <tr className="border-b-2 border-w-line bg-w-sand/45">
            {columns.map((column, index) => {
              const active = sort?.column === index;
              const next = active && sort.direction === "ascending" ? "descending" : "ascending";
              const Icon = !active ? CaretUpDown : sort.direction === "ascending" ? CaretUp : CaretDown;
              return (
                <th key={index} scope="col" aria-sort={active ? sort.direction : undefined} className={cn("p-0 text-w-xs font-semibold text-w-text2", numeric[index] && "text-right")}>
                  <button type="button" onClick={() => changeSort(index)} aria-label={`${column.label}, sort ${next}`} title={`Sort ${next}`} className={cn("flex min-h-10 w-full items-center gap-1.5 rounded-none px-3 py-2.5 text-left outline-none transition-colors duration-100 hover:bg-w-sand/70 hover:text-w-strong focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-w-teal", numeric[index] && "justify-end text-right")}>
                    <span className="max-w-[16rem] [overflow-wrap:anywhere]">{column.label}</span>
                    <Icon aria-hidden size={12} weight={active ? "bold" : "regular"} className={cn("shrink-0", !active && "text-w-faint")} />
                  </button>
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {shown.map((row) => (
            <tr key={row.id} className="border-t border-w-line transition-colors duration-100 first:border-t-0 hover:bg-w-sand/35">
              {columns.map((_, index) => {
                const Cell = index === 0 ? "th" : "td";
                const item = row.cells[index];
                return (
                  <Cell key={index} scope={index === 0 ? "row" : undefined} className={cn("px-3 py-2.5 align-top font-normal", index === 0 ? "font-semibold text-w-strong" : "text-w-text", numeric[index] ? "whitespace-nowrap text-right tabular-nums" : "max-w-[24rem] [overflow-wrap:anywhere]")}>
                    {item?.text ?? (item?.value === null || item?.value === undefined ? "" : String(item.value))}
                  </Cell>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
