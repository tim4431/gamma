// Type-only helpers for Gamma's interactive forms and custom dialogs.
import type * as React from "react";
import type { ExtensionUI } from "./widgets";
import type { Gamma, ViewAction, ExtensionState } from "./gamma";

type Size = "compact" | "regular" | "wide";
type Field = { label?: string; hint?: string; placeholder?: string; required?: boolean };
type Option = string | { label: string; value: string; disabled?: boolean };
export type FormField = Field & (
  | { type: "text" | "textarea"; default?: string; maxLength?: number }
  | { type: "date" | "time"; default?: string }
  | { type: "number" | "integer"; default?: number }
  | { type: "toggle"; default?: boolean }
  | { type: "select"; options: readonly Option[]; default?: string }
);

/** Blank optional fields are absent. Toggles always send a boolean. */
export type FormValues = Record<string, string | number | boolean | undefined>;
type Validation = void | null | string | Record<string, string | undefined>;
export interface FormOptions {
  title?: string;
  message?: string;
  fields: Record<string, FormField>;
  validate?(values: FormValues): Validation | Promise<Validation>;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  size?: Size;
}
export interface FormProps extends Omit<FormOptions, "size"> {
  busy?: boolean;
  onSubmit(values: FormValues): unknown;
  onCancel?(): void;
}

export interface ScheduleFormProps {
  state: Pick<ExtensionState, "zone" | "schedules" | "revision">;
  actions: readonly Pick<ViewAction, "id" | "title" | "schedule">[];
  gamma: Pick<Gamma, "configure">;
  busy?: boolean;
}

export interface DialogOptions<T = unknown> {
  title?: string;
  message?: string;
  size?: Size;
  render(props: {
    React: typeof React;
    ui: ExtensionUI;
    gamma: Gamma;
    close(value?: T | null): void;
    cancel(): void;
  }): React.ReactNode;
  buttons?: readonly {
    label: string;
    value?: T | null;
    variant?: "default" | "primary" | "danger" | "ghost";
    disabled?: boolean;
  }[];
}
