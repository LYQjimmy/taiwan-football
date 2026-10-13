interface Fetcher {
  fetch(input: Request | string | URL, init?: RequestInit): Promise<Response>;
}

type D1Value = null | number | string | ArrayBuffer;

interface D1Result<T = Record<string, unknown>> {
  success: boolean;
  results?: T[];
  meta?: Record<string, unknown>;
  error?: string;
}

interface D1PreparedStatement {
  bind(...values: D1Value[]): D1PreparedStatement;
  first<T = Record<string, unknown>>(columnName?: string): Promise<T | null>;
  run<T = Record<string, unknown>>(): Promise<D1Result<T>>;
  all<T = Record<string, unknown>>(): Promise<D1Result<T>>;
  raw<T = unknown[]>(options?: { columnNames?: boolean }): Promise<T[]>;
}

interface D1Database {
  prepare(query: string): D1PreparedStatement;
  batch<T = Record<string, unknown>>(
    statements: D1PreparedStatement[],
  ): Promise<D1Result<T>[]>;
}

declare module "cloudflare:workers" {
  export const env: {
    DB?: D1Database;
    META_PAGE_ACCESS_TOKEN?: string;
    META_IG_BUSINESS_ACCOUNT_ID?: string;
    META_GRAPH_API_VERSION?: string;
    GEMINI_API_KEY?: string;
    MATCHES_SIDECAR_TOKEN?: string;
    [binding: string]: unknown;
  };
}
