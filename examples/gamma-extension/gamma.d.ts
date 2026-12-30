// Browser API 2.7. Type imports only. Use the React instance supplied by Gamma.
import type * as React from "react";
import type { ExtensionUI } from "./widgets";
import type { FormOptions, FormValues, DialogOptions } from "./forms";

type Values = Record<string, unknown>;
type Revision = { revision: string };
type Version = Revision & { storageVersion: number };
type Write = Promise<{ version: number }>;
type Entry = { id: string; action: string };
type ModelStatus = {
  ready: boolean;
  why: string;
  message: string;
  model: { label: string; provider: string; mode: "native" | "chat"; images: boolean | null;
    context: number | null; reply: number | null } | null;
};
export interface ExtensionState<Settings extends object = Values> extends Version {
  settings: Settings;
  zone: string;
  schedules: Record<string, string>;
  permissions?: Record<string, boolean>;
  running: boolean;
  error: string;
  job?: (Entry & { state: "running" | "stopping"; scheduled: boolean; started: string; queuedBy: string;
    progress: { done: number | null; total: number | null; message: string | null } }) | null;
  waiting?: (Entry & { scheduled: boolean; queuedBy: string; after: string | null; waitsFor: "line" | "server" | "time" })[];
  last?: (Entry & { state: "done" | "failed" | "cancelled";
    reason: "" | "error" | "stopped" | "settings" | "disabled" | "updated" | "read_only" | "interrupted";
    error: string; finished: string; followUp: string }) | null;
  host?: { apiVersion: string };
  ai?: {
    chat: ModelStatus;
    decision: ModelStatus;
    today: { requests: number; input: number; output: number; cost: number | null; unpriced: number } | null;
  };
}

/** Use as the return type for a background action. Older clients omit queued. */
export type BackgroundResult = { job: string; queued?: boolean };

export interface ViewAction {
  id: string;
  title: string;
  background: boolean;
  schedule: boolean;
  inputs?: Record<string, { type: "string" | "integer" | "number" | "boolean" | "strings";
    description: string; choices?: string[]; required?: boolean }>;
}

type Question = { title?: string; message?: string; confirmLabel?: string; cancelLabel?: string; danger?: boolean };
type Field = { label?: string; value?: string; placeholder?: string };
type Handle = { close(): void };
export interface UIService {
  form(options: FormOptions): Promise<FormValues | null>;
  dialog<T = unknown>(options: DialogOptions<T>): Promise<T | null>;
  prompt(options: string | (Question & Field & {
    required?: boolean; maxLength?: number; multiline?: boolean;
  })): Promise<string | null>;
  confirm(options: string | Question): Promise<boolean>;
  pick(options: Question & Field & {
    items: readonly (string | { value: string; label: string; description?: string; disabled?: boolean })[];
  }): Promise<string | null>;
  message(options: string | { text: string; level?: "info" | "success" | "warning" | "error";
    duration?: number; action?: { label: string; run(): unknown } }): Handle;
  progress(text: string): Handle & { update(text: string): void };
}

/** Optionally specify the package's storage keys and settings for editor completion. */
export interface Gamma<Stored extends object = Values, Settings extends object = Values> {
  readonly id: string;
  /** Older browser clients can connect to a new server. */
  readonly ui?: UIService;
  showMessage(text: string): void;
  getState(): Promise<ExtensionState<Settings>>;
  configure(changes?: Partial<Pick<ExtensionState<Settings>, "settings" | "zone" | "schedules">>, expected?: Revision): Promise<void>;
  permissions?: { request(name: "ai"): Promise<boolean> };
  storage: {
    list(): Promise<{ key: string; updated: string }[]>;
    get: string extends keyof Stored
      ? <T = unknown>(key: string) => Promise<T | undefined>
      : <K extends keyof Stored & string>(key: K) => Promise<Stored[K] | undefined>;
    set<K extends keyof Stored & string>(key: K, value: Stored[K], expected?: Version): Write;
    delete(key: keyof Stored & string, expected?: Version): Write;
    update(changes: { set?: Partial<Stored>; delete?: readonly (keyof Stored & string)[] }, expected?: Version): Write;
  };
  backend: {
    call<T = unknown>(name: string, args?: Values): Promise<T>;
    stop?(id: string): Promise<void>;
  };
  commands: { execute<T = unknown>(name: string, args?: Values): Promise<T> };
  views: { open(id: string, target?: unknown): void };
  layouts: { apply(id: string): void };
  events: { on(name: "page.opened" | "page.closed", handler: (page: { id: string }) => unknown): () => void };
  workspace: {
    readonly id: string;
    readonly pageId: string | null;
    pages?(): Promise<{ id: string; title: string; folders: string[] }[]>;
    openPage(id: string): Promise<void>;
    /** Recheck at the point of use. A saved handle returns false if editing was disabled since. */
    createPage: ((title: string) => Promise<void> | false) | null;
    importPdf: ((url: string) => Promise<void> | false) | null;
    papers?(): Promise<{ id: string; title: string; authors: string[]; year: string; doi: string;
      arxivId: string; url: string; folders: string[]; added: string }[]>;
  };
  chat?: { quote(markdown: string): void };
}

type IconName = "Book" | "Calendar" | "Check" | "ChevronDown" | "Clock" | "ExternalLink" | "Plus" | "Refresh" | "Search" | "Sliders";
type ExtraIcon = "AlertCircle" | "ArrowLeft" | "ArrowRight" | "Copy" | "Download" | "File" | "Folder" | "Grid" | "Info" | "Settings" | "Star" | "Trash" | "Upload" | "X";
type Icon = React.ComponentType<{ size?: number; className?: string }>;

export interface ViewProps<Stored extends object = Values, Settings extends object = Values> {
  React: typeof React;
  ui?: ExtensionUI;
  actions?: readonly ViewAction[];
  gamma: Gamma<Stored, Settings>;
  icons: Record<IconName, Icon> & Partial<Record<ExtraIcon, Icon>>;
  locale: string;
  state: ExtensionState<Settings>;
  viewId: string;
  busy: boolean;
  visible: boolean;
  navigation?: { target: unknown };
  /** Dialog only. Register in a React effect and return the cleanup it gives you. */
  confirmClose?(options: string | Question): () => void;
  close(): void;
}
