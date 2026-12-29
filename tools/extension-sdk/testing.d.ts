import type { Gamma, ExtensionState, UIService } from "./types/gamma.js";
type Data = Record<string, unknown>;
type Method = (args: Data) => unknown;
export interface MockOptions {
  id?: string;
  state?: Partial<ExtensionState>;
  storage?: Data;
  answers?: unknown[];
  actions?: Record<string, Method>;
  commands?: Record<string, (gamma: MockClient, args: Data) => unknown>;
  pages?: { id: string; title: string; folders: string[] }[];
  papers?: Awaited<ReturnType<NonNullable<Gamma["workspace"]["papers"]>>>;
}
export type MockClient = Gamma & {
  ui: UIService;
  calls: { method: string; args: unknown[] }[];
  answers: unknown[];
  messages: Map<number, { text: string; level?: string; action?: { label: string; run(): unknown } }>;
  emit(name: "page.opened" | "page.closed", page: { id: string }): Promise<void>;
};
export function mockGamma(options?: MockOptions): MockClient;
