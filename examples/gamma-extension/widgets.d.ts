// Type-only reference for the ui view prop. Uses @types/react 19.
import type { ComponentPropsWithRef, CSSProperties, ReactElement, ReactNode } from "react";
import type { ViewAction } from "./gamma";
import type { FormProps, ScheduleFormProps } from "./forms";

type Widget<Props> = (props: Props) => ReactElement;
type Look = { className?: string; style?: CSSProperties };
type FieldProps = { label?: string; hint?: ReactNode; error?: ReactNode };
type ValueProps = FieldProps & {
  value?: string;
  defaultValue?: string;
  onChange?: (value: string) => void;
};
type TextField<Tag extends "input" | "textarea"> =
  Omit<ComponentPropsWithRef<Tag>, keyof ValueProps | "children" | "type"> & ValueProps;
type ButtonProps = ComponentPropsWithRef<"button"> & {
  variant?: "default" | "primary" | "danger" | "ghost";
  size?: "sm";
  busy?: boolean;
};
type Choice = {
  value: string;
  label: string;
  disabled?: boolean;
  detail?: string;
  group?: string;
  keywords?: readonly string[];
};
type SelectProps = FieldProps & Look & {
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: readonly (string | Choice)[];
  "aria-label"?: string;
  name?: string;
  placeholder?: string;
  searchAt?: number;
  disabled?: boolean;
};
type Page = {
  id: string;
  title: string;
  folders?: readonly string[];
};
type Paper = Page & {
  authors?: readonly string[];
  year?: string;
  doi?: string;
  arxivId?: string;
};
export interface TreeItem {
  value: string;
  label: string;
  children?: readonly TreeItem[];
}

export interface TableProps<Row extends { id: string } = { id: string; [key: string]: unknown }> extends Look {
  label: string;
  columns: readonly {
    key: string;
    label: string;
    sortable?: boolean;
    render?: (row: Row) => ReactNode;
  }[];
  rows: readonly Row[];
  pageSize?: number;
  filterable?: boolean;
  selected?: readonly string[];
  onSelectionChange?: (ids: string[]) => void;
  empty?: ReactNode;
}

/** Gamma view components. Test for the ui prop before use on older clients. */
export interface ExtensionUI {
  useDraft<T>(key: string, initial: T | (() => T)): [T, import("react").Dispatch<import("react").SetStateAction<T>>];
  /** Supply exactly one control, either as children or the third createElement argument. */
  readonly Field: Widget<FieldProps & { children?: ReactElement }>;
  readonly Input: Widget<TextField<"input"> & {
    type?: "text" | "email" | "search" | "password" | "number" | "tel" | "url" | "date" | "time";
    onEnter?: (value: string) => void;
  }>;
  readonly TextArea: Widget<TextField<"textarea">>;
  readonly DatePicker: Widget<TextField<"input"> & { min?: string; max?: string; onEnter?: (value: string) => void }>;
  readonly Select: Widget<SelectProps>;
  readonly MultiSelect: Widget<Omit<SelectProps, "value" | "onChange"> & {
    value: readonly string[];
    onChange: (values: string[]) => void;
  }>;
  readonly PagePicker: Widget<Omit<SelectProps, "options"> & { pages: readonly Page[] }>;
  readonly PaperPicker: Widget<Omit<SelectProps, "options"> & { papers: readonly Paper[] }>;
  readonly Toggle: Widget<Look & {
    label: string;
    "aria-label"?: string;
    hint?: ReactNode;
    name?: string;
    checked: boolean;
    onChange: (checked: boolean) => void;
    disabled?: boolean;
  }>;
  readonly Button: Widget<ButtonProps>;
  readonly AsyncButton: Widget<Omit<ButtonProps, "onClick" | "type" | "onError"> & {
    run: () => unknown;
    onError?: (error: unknown) => void;
  }>;
  readonly Menu: Widget<{
    label: string;
    items: readonly { label: string; onClick: () => void; danger?: boolean; disabled?: boolean }[];
    disabled?: boolean;
  }>;
  readonly Notice: Widget<{
    children?: ReactNode;
    tone?: "info" | "success" | "warning" | "error";
    className?: string;
  }>;
  readonly Spinner: Widget<{ label?: string; className?: string }>;
  readonly Progress: Widget<Omit<ComponentPropsWithRef<"progress">, "value" | "max"> & {
    label: string;
    value?: number;
    max?: number;
  }>;
  readonly Section: Widget<ComponentPropsWithRef<"section">>;
  readonly EmptyState: Widget<Look & { title: string; description?: ReactNode; action?: ReactNode }>;
  readonly Markdown: Widget<Look & { text: string }>;
  readonly Table: {
    <Row extends { id: string }>(props: TableProps<Row>): ReactElement;
    (props: TableProps): ReactElement;
  };
  readonly Tree: Widget<Look & {
    label: string;
    items: readonly TreeItem[];
    value: string;
    onChange: (value: string) => void;
    defaultExpanded?: readonly string[];
  }>;
  readonly SplitPane: Widget<Look & {
    first: ReactNode;
    second: ReactNode;
    label?: string;
    direction?: "horizontal" | "vertical";
    defaultSize?: number;
    minSize?: number;
  }>;
  readonly Tabs: Widget<Look & {
    label: string;
    value: string;
    onChange: (value: string) => void;
    items: readonly { value: string; label: string; content: ReactNode; disabled?: boolean }[];
  }>;
  readonly Form: Widget<FormProps>;
  readonly ScheduleForm: (props: ScheduleFormProps) => ReactElement | null;
  readonly ScheduleFields: Widget<{
    actions: readonly { id: string; title: string }[];
    state: { zone: string; schedules: Readonly<Record<string, string>> };
    disabled?: boolean;
  }>;
  readonly ActionForm: Widget<{
    action: Pick<ViewAction, "title" | "inputs"> & Partial<ViewAction>;
    busy?: boolean;
    onSubmit: (args: Record<string, string | string[] | boolean | number>) => unknown;
  }>;
}
