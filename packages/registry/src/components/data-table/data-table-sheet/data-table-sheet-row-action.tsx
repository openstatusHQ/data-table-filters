import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "@dtf/registry/components/ui/dropdown-menu";
import { useCopyToClipboard } from "@dtf/registry/hooks/use-copy-to-clipboard";
import {
  OPERATOR_PREFIXES,
  splitOperator,
  type FilterOperator,
} from "@dtf/registry/lib/delimiters";
import { StoreContext } from "@dtf/registry/lib/store/context";
import { boxRadiusClassName } from "@dtf/registry/lib/style";
import type { DataTableFeatures } from "@dtf/registry/lib/table/features";
import { cn } from "@dtf/registry/lib/utils";
import { RowData, Table } from "@tanstack/react-table";
import { endOfDay, endOfHour, startOfDay, startOfHour } from "date-fns";
import {
  Ban,
  CalendarClock,
  CalendarDays,
  CalendarSearch,
  ChevronLeft,
  ChevronRight,
  Copy,
  Equal,
  Search,
} from "lucide-react";
import { useContext } from "react";
import { DataTableFilterField } from "../types";

/**
 * An operator's prefix at the end of its menu item, in the command's notation:
 * "Exact" writes what `host:=acme-shop.com` does. Hidden from assistive
 * technology, which has the item's words.
 */
function OperatorShortcut({ operator }: { operator: FilterOperator }) {
  return (
    <DropdownMenuShortcut aria-hidden="true" className="font-mono">
      {OPERATOR_PREFIXES[operator]}
    </DropdownMenuShortcut>
  );
}

interface DataTableSheetRowActionProps<
  TData extends RowData,
  TFields extends DataTableFilterField<TData>,
> extends Omit<
    React.ComponentPropsWithRef<typeof DropdownMenuTrigger>,
    "value"
  > {
  fieldValue: TFields["value"];
  filterFields: TFields[];
  /** The row's value. A list for an array column: one value per member. */
  value: string | number | boolean | readonly (string | number | boolean)[];
  table: Table<DataTableFeatures, TData>;
}

export function DataTableSheetRowAction<
  TData extends RowData,
  TFields extends DataTableFilterField<TData>,
>({
  fieldValue,
  filterFields,
  value: rowValue,
  children,
  className,
  table,
  onKeyDown,
  ...props
}: DataTableSheetRowActionProps<TData, TFields>) {
  const { copy, isCopied } = useCopyToClipboard();
  // Read without `useStoreContext`, which throws: a sheet outside a store
  // provider, or a field without operators, keeps the menu it always had.
  const schema = useContext(StoreContext)?.schema;
  const field = filterFields.find((field) => field.value === fieldValue);
  const column = table.getColumn(fieldValue.toString());

  if (!field || !column) return null;

  // Regression: an array column arrived as its members joined (`"a,b"`),
  // which is no member: a checkbox filter by it matched nothing, and an
  // exclusion by it left the row in.
  const members = Array.isArray(rowValue) ? rowValue : [rowValue];
  const value = Array.isArray(rowValue) ? String(rowValue) : rowValue;
  const withMembers = (list: unknown[]) => [
    ...list,
    ...members.filter((member) => !list.includes(member)),
  ];

  // The operators the field's filter reads (`field.withOperators`). An item
  // is only offered for one of these: any other is not a filter at all.
  const key = fieldValue.toString();
  const operators: readonly FilterOperator[] =
    (schema && Object.hasOwn(schema, key)
      ? schema[key]._config.operators
      : undefined) ?? [];
  const has = (operator: FilterOperator) => operators.includes(operator);
  // A schema written by hand can list every operator on every field. An exact
  // match is on text and a comparison on a number, so the value decides too.
  const isText = typeof value === "string";
  const isNumber = typeof value === "number";

  function renderOptions() {
    if (!field) return null;
    switch (field.type) {
      case "checkbox":
        return (
          <DropdownMenuGroup>
            <DropdownMenuItem
              onClick={() => {
                // "Include" is a plain filter. One set with an operator from
                // the command (`level:!error`) is replaced rather than added
                // to: including a value in a negated list would exclude it.
                const current = splitOperator(column?.getFilterValue());
                const filterValue =
                  current.operator === null && Array.isArray(current.value)
                    ? current.value
                    : [];
                column?.setFilterValue(withMembers(filterValue));
              }}
            >
              <Search />
              <span className="truncate">Include</span>
            </DropdownMenuItem>
            {has("not") ? (
              <DropdownMenuItem
                onClick={() => {
                  // The mirror of "Include": added to a negated list, and a
                  // plain one is replaced.
                  const current = splitOperator(column?.getFilterValue());
                  const excluded =
                    current.operator === "not" && Array.isArray(current.value)
                      ? current.value
                      : [];
                  column?.setFilterValue({
                    operator: "not",
                    value: withMembers(excluded),
                  });
                }}
              >
                <Ban />
                <span className="truncate">Exclude</span>
                <OperatorShortcut operator="not" />
              </DropdownMenuItem>
            ) : null}
          </DropdownMenuGroup>
        );
      case "input":
        return (
          <DropdownMenuGroup>
            <DropdownMenuItem onClick={() => column?.setFilterValue(value)}>
              <Search />
              <span className="truncate">Include</span>
            </DropdownMenuItem>
            {isText && has("is") ? (
              <DropdownMenuItem
                onClick={() =>
                  column?.setFilterValue({ operator: "is", value })
                }
              >
                <Equal />
                <span className="truncate">Exact</span>
                <OperatorShortcut operator="is" />
              </DropdownMenuItem>
            ) : null}
            {has("not") ? (
              <DropdownMenuItem
                onClick={() =>
                  column?.setFilterValue({ operator: "not", value })
                }
              >
                <Ban />
                <span className="truncate">Exclude</span>
                <OperatorShortcut operator="not" />
              </DropdownMenuItem>
            ) : null}
            {isNumber && has("lte") ? (
              <DropdownMenuItem
                onClick={() =>
                  column?.setFilterValue({ operator: "lte", value })
                }
              >
                <ChevronLeft />
                <span className="truncate">At most</span>
                <OperatorShortcut operator="lte" />
              </DropdownMenuItem>
            ) : null}
            {isNumber && has("gte") ? (
              <DropdownMenuItem
                onClick={() =>
                  column?.setFilterValue({ operator: "gte", value })
                }
              >
                <ChevronRight />
                <span className="truncate">At least</span>
                <OperatorShortcut operator="gte" />
              </DropdownMenuItem>
            ) : null}
          </DropdownMenuGroup>
        );
      case "slider":
        return (
          <DropdownMenuGroup>
            <DropdownMenuItem
              // With the operator this is the comparison itself (`<=974`), as
              // the command writes it: a list of one number. Without it, a
              // range from a floor the data may not have.
              onClick={() =>
                column?.setFilterValue(
                  has("lte") ? { operator: "lte", value: [value] } : [0, value],
                )
              }
            >
              {/* FIXME: change icon as it is not clear */}
              <ChevronLeft />
              <span className="truncate">Less or equal than</span>
              {has("lte") ? <OperatorShortcut operator="lte" /> : null}
            </DropdownMenuItem>
            <DropdownMenuItem
              onClick={() =>
                column?.setFilterValue(
                  has("gte")
                    ? { operator: "gte", value: [value] }
                    : [value, 5000],
                )
              }
            >
              {/* FIXME: change icon as it is not clear */}
              <ChevronRight />
              <span className="truncate">Greater or equal than</span>
              {has("gte") ? <OperatorShortcut operator="gte" /> : null}
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => column?.setFilterValue([value])}>
              <Equal />
              <span className="truncate">Equal to</span>
            </DropdownMenuItem>
          </DropdownMenuGroup>
        );
      case "timerange":
        const date = new Date(value as string | number);
        return (
          <DropdownMenuGroup>
            <DropdownMenuItem onClick={() => column?.setFilterValue([date])}>
              <CalendarSearch />
              <span className="truncate">Exact timestamp</span>
            </DropdownMenuItem>
            <DropdownMenuItem
              onClick={() => {
                const start = startOfHour(date);
                const end = endOfHour(date);
                column?.setFilterValue([start, end]);
              }}
            >
              <CalendarClock />
              <span className="truncate">Same hour</span>
            </DropdownMenuItem>
            <DropdownMenuItem
              onClick={() => {
                const start = startOfDay(date);
                const end = endOfDay(date);
                column?.setFilterValue([start, end]);
              }}
            >
              <CalendarDays />
              <span className="truncate">Same day</span>
            </DropdownMenuItem>
          </DropdownMenuGroup>
        );
      default:
        return null;
    }
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        className={cn(
          "focus-visible:border-ring focus-visible:ring-ring/50 transition-all outline-none focus-visible:ring-[3px]",
          boxRadiusClassName,
          "relative",
          className,
        )}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") {
            // REMINDER: default behavior is to open the dropdown menu
            // But because we use it to navigate between rows, we need to prevent it
            // and only use "Enter" to select the option
            e.preventDefault();
          }
          onKeyDown?.(e);
        }}
        {...props}
      >
        {children}
        {isCopied ? (
          <div className="bg-background/70 absolute inset-0 place-content-center">
            Value copied
          </div>
        ) : null}
      </DropdownMenuTrigger>
      {/* Grows with its longest item, which an operator's symbol makes
          longer; past the cap the words are cut, never wrapped. */}
      <DropdownMenuContent
        align="start"
        side="left"
        className="max-w-64 min-w-48"
      >
        {renderOptions()}
        <DropdownMenuSeparator />
        <DropdownMenuItem
          onClick={() => copy(String(value), { timeout: 1000 })}
        >
          <Copy />
          <span className="truncate">Copy value</span>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
