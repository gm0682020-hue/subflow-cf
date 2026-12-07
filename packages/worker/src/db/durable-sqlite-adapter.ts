import { Column } from 'drizzle-orm/column';
import { entityKind, is } from 'drizzle-orm/entity';
import { DefaultLogger, NoopLogger, type Logger } from 'drizzle-orm/logger';
import {
  createTableRelationsHelpers,
  extractTablesRelationalConfig,
  type ExtractTablesWithRelations,
  type RelationalSchemaConfig,
  type TablesRelationalConfig,
} from 'drizzle-orm/relations';
import { fillPlaceholders, sql, SQL, type Query } from 'drizzle-orm/sql';
import { BaseSQLiteDatabase } from 'drizzle-orm/sqlite-core/db';
import { SQLiteSyncDialect } from 'drizzle-orm/sqlite-core/dialect';
import type { SelectedFieldsOrdered } from 'drizzle-orm/sqlite-core/query-builders/select.types';
import {
  SQLitePreparedQuery,
  SQLiteSession,
  SQLiteTransaction,
  type PreparedQueryConfig,
  type SQLiteExecuteMethod,
  type SQLiteTransactionConfig,
} from 'drizzle-orm/sqlite-core/session';
import { getTableName } from 'drizzle-orm/table';
import type { DrizzleConfig } from 'drizzle-orm/utils';
import * as baseSchema from './schema.js';
import * as cfSchema from './cloudflare-schema.js';

export const fullSchema = { ...baseSchema, ...cfSchema };

export interface SqliteRunResult {
  changes: number;
  lastInsertRowid: number | bigint;
}

export interface SqliteRawStatement {
  all(...params: unknown[]): unknown[][];
  get(...params: unknown[]): unknown[] | undefined;
}

export interface SqliteStatement {
  run(...params: unknown[]): SqliteRunResult;
  all<T = Record<string, unknown>>(...params: unknown[]): T[];
  get<T = Record<string, unknown>>(...params: unknown[]): T | undefined;
  raw(): SqliteRawStatement;
}

export interface SqliteClient {
  readonly open: boolean;
  readonly name: string;
  readonly storage: DurableObjectStorage;
  prepare(querySql: string): SqliteStatement;
  pragma(source: string, options?: { simple?: boolean }): unknown;
  exec(querySql: string): void;
  transaction<T>(fn: () => T): T;
}

function normalizeSqlParam(value: unknown): SqlStorageValue {
  if (value === undefined) return null;
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (typeof value === 'bigint') {
    if (value >= BigInt(Number.MIN_SAFE_INTEGER) && value <= BigInt(Number.MAX_SAFE_INTEGER)) {
      return Number(value);
    }
    return String(value);
  }
  if (typeof Buffer !== 'undefined' && Buffer.isBuffer(value)) {
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength).slice().buffer;
  }
  if (value instanceof Uint8Array) {
    return value.slice().buffer;
  }
  return value as SqlStorageValue;
}

function execSql(sqlStorage: SqlStorage, querySql: string, params: unknown[]) {
  try {
    if (params.length === 0) {
      return sqlStorage.exec(querySql);
    }
    const normalized = params.map(normalizeSqlParam);
    return sqlStorage.exec(querySql, ...normalized);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`${msg} | SQL=${querySql} | PARAMS=${JSON.stringify(params)}`);
  }
}

/**
 * Provides a synchronous better-sqlite3 compatible interface backed by
 * Cloudflare Durable Object SQLite (`ctx.storage.sql` + `transactionSync`).
 */
export function createDurableSqliteClient(
  storage: DurableObjectStorage,
  name = 'durable-object-sqlite'
): SqliteClient {
  let txDepth = 0;

  const client: SqliteClient = {
    open: true,
    name,
    storage,
    prepare(querySql: string): SqliteStatement {
      return {
        run(...params: unknown[]): SqliteRunResult {
          const cursor = execSql(storage.sql, querySql, params);
          return {
            changes: Number(cursor.rowsWritten ?? 0),
            lastInsertRowid: 0,
          };
        },
        all<T = Record<string, unknown>>(...params: unknown[]): T[] {
          const cursor = execSql(storage.sql, querySql, params);
          return cursor.toArray() as T[];
        },
        get<T = Record<string, unknown>>(...params: unknown[]): T | undefined {
          const cursor = execSql(storage.sql, querySql, params);
          return cursor.toArray()[0] as T | undefined;
        },
        raw(): SqliteRawStatement {
          return {
            all(...params: unknown[]): unknown[][] {
              const cursor = execSql(storage.sql, querySql, params);
              return Array.from(cursor.raw());
            },
            get(...params: unknown[]): unknown[] | undefined {
              const cursor = execSql(storage.sql, querySql, params);
              const next = cursor.raw().next();
              return next.done ? undefined : next.value;
            },
          };
        },
      };
    },
    pragma(source: string, options?: { simple?: boolean }): unknown {
      const cleaned = source.trim().replace(/^PRAGMA\s+/i, '');
      const key = cleaned.split(/[\s=(]/)[0]?.toLowerCase() ?? '';
      try {
        const cursor = storage.sql.exec(`PRAGMA ${cleaned}`);
        if (options?.simple) {
          const next = cursor.raw().next();
          return next.done ? undefined : next.value[0];
        }
        return cursor.toArray();
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (!msg.includes('SQLITE_AUTH') && !msg.includes('not authorized')) {
          throw err;
        }
        if (options?.simple) {
          switch (key) {
            case 'journal_mode':
              return 'durable-sqlite';
            case 'quick_check':
            case 'integrity_check':
              return 'ok';
            case 'page_size':
              return 4096;
            case 'page_count':
              return Math.ceil(Number(storage.sql.databaseSize ?? 0) / 4096);
            case 'freelist_count':
              return 0;
            default:
              return undefined;
          }
        }
        return [];
      }
    },
    exec(querySql: string): void {
      storage.sql.exec(querySql);
    },
    transaction<T>(fn: () => T): T {
      if (txDepth > 0) {
        return fn();
      }
      txDepth++;
      try {
        return storage.transactionSync(() => fn());
      } finally {
        txDepth--;
      }
    },
  };

  return client;
}

type DOQueryConfig = Omit<PreparedQueryConfig, 'statement' | 'run'>;

interface DriverDecoder {
  mapFromDriverValue(value: unknown): unknown;
}

function getDecoder(field: SelectedFieldsOrdered[number]['field']): DriverDecoder {
  if (is(field, Column)) {
    return field as unknown as DriverDecoder;
  }
  if (is(field, SQL)) {
    return (field as unknown as { decoder: DriverDecoder }).decoder;
  }
  return (field as unknown as { sql: { decoder: DriverDecoder } }).sql.decoder;
}

function mapResultRow(
  columns: SelectedFieldsOrdered,
  row: unknown[],
  joinsNotNullableMap: Record<string, boolean> | undefined
): Record<string, unknown> {
  const nullifyMap: Record<string, string | false> = {};
  const result: Record<string, unknown> = {};

  for (let columnIndex = 0; columnIndex < columns.length; columnIndex++) {
    const { path, field } = columns[columnIndex]!;
    const decoder = getDecoder(field);

    let node: Record<string, unknown> = result;
    for (let i = 0; i < path.length - 1; i++) {
      const chunk = path[i]!;
      if (!(chunk in node) || typeof node[chunk] !== 'object' || node[chunk] === null) {
        node[chunk] = {};
      }
      node = node[chunk] as Record<string, unknown>;
    }

    const leafKey = path[path.length - 1]!;
    const rawValue = row[columnIndex];
    const value = rawValue === null ? null : decoder.mapFromDriverValue(rawValue);
    node[leafKey] = value;

    if (joinsNotNullableMap && is(field, Column) && path.length === 2) {
      const objectName = path[0]!;
      const tableName = getTableName(field.table);
      if (!(objectName in nullifyMap)) {
        nullifyMap[objectName] = value === null ? tableName : false;
      } else if (typeof nullifyMap[objectName] === 'string' && nullifyMap[objectName] !== tableName) {
        nullifyMap[objectName] = false;
      }
    }
  }

  if (joinsNotNullableMap) {
    for (const [objectName, tableName] of Object.entries(nullifyMap)) {
      if (typeof tableName === 'string' && !joinsNotNullableMap[tableName]) {
        result[objectName] = null;
      }
    }
  }

  return result;
}

export class DurableSqlitePreparedQuery<
  T extends DOQueryConfig = DOQueryConfig,
> extends SQLitePreparedQuery<{
  type: 'sync';
  run: SqliteRunResult;
  all: T['all'];
  get: T['get'];
  values: T['values'];
  execute: T['execute'];
}> {
  static override readonly [entityKind] = 'SubFlowDurableSqlitePreparedQuery';

  constructor(
    private readonly client: SqliteClient,
    query: Query,
    private readonly logger: Logger,
    private readonly fields: SelectedFieldsOrdered | undefined,
    executeMethod: SQLiteExecuteMethod,
    private readonly _isResponseInArrayMode: boolean,
    private readonly customResultMapper?: (rows: unknown[][]) => unknown
  ) {
    super('sync', executeMethod, query);
  }

  private getJoinsMap(): Record<string, boolean> | undefined {
    return (this as unknown as { joinsNotNullableMap?: Record<string, boolean> }).joinsNotNullableMap;
  }

  override run(placeholderValues?: Record<string, unknown>): SqliteRunResult {
    const params = fillPlaceholders(this.query.params, placeholderValues ?? {});
    this.logger.logQuery(this.query.sql, params);
    return this.client.prepare(this.query.sql).run(...params);
  }

  override all(placeholderValues?: Record<string, unknown>): T['all'] {
    const { fields, query, logger, client, customResultMapper } = this;
    if (!fields && !customResultMapper) {
      const params = fillPlaceholders(query.params, placeholderValues ?? {});
      logger.logQuery(query.sql, params);
      return client.prepare(query.sql).all(...params) as T['all'];
    }
    const rows = this.values(placeholderValues) as unknown[][];
    if (customResultMapper) {
      return customResultMapper(rows) as T['all'];
    }
    const joinsMap = this.getJoinsMap();
    return rows.map((row) => mapResultRow(fields!, row, joinsMap)) as T['all'];
  }

  override get(placeholderValues?: Record<string, unknown>): T['get'] {
    const params = fillPlaceholders(this.query.params, placeholderValues ?? {});
    this.logger.logQuery(this.query.sql, params);
    const { fields, customResultMapper, query, client } = this;
    if (!fields && !customResultMapper) {
      return client.prepare(query.sql).get(...params) as T['get'];
    }
    const row = client.prepare(query.sql).raw().get(...params);
    if (!row) {
      return undefined as T['get'];
    }
    if (customResultMapper) {
      return customResultMapper([row]) as T['get'];
    }
    return mapResultRow(fields!, row, this.getJoinsMap()) as T['get'];
  }

  override values(placeholderValues?: Record<string, unknown>): T['values'] {
    const params = fillPlaceholders(this.query.params, placeholderValues ?? {});
    this.logger.logQuery(this.query.sql, params);
    return this.client.prepare(this.query.sql).raw().all(...params) as T['values'];
  }

  isResponseInArrayMode(): boolean {
    return this._isResponseInArrayMode;
  }
}

export class DurableSqliteTransaction<
  TFullSchema extends Record<string, unknown>,
  TSchema extends TablesRelationalConfig,
> extends SQLiteTransaction<'sync', SqliteRunResult, TFullSchema, TSchema> {
  static override readonly [entityKind] = 'SubFlowDurableSqliteTransaction';

  constructor(
    private readonly txDialect: SQLiteSyncDialect,
    private readonly txSession: SQLiteSession<'sync', SqliteRunResult, TFullSchema, TSchema>,
    schema: RelationalSchemaConfig<TSchema> | undefined,
    nestedIndex = 0
  ) {
    super('sync', txDialect, txSession, schema, nestedIndex);
  }

  override transaction<T>(
    transaction: (tx: DurableSqliteTransaction<TFullSchema, TSchema>) => T
  ): T {
    const tx = new DurableSqliteTransaction<TFullSchema, TSchema>(
      this.txDialect,
      this.txSession,
      this.schema,
      this.nestedIndex + 1
    );
    const savepointName = `sp_${this.nestedIndex}`;
    this.txSession.run(sql.raw(`SAVEPOINT ${savepointName}`));
    try {
      const result = transaction(tx);
      this.txSession.run(sql.raw(`RELEASE SAVEPOINT ${savepointName}`));
      return result;
    } catch (error) {
      this.txSession.run(sql.raw(`ROLLBACK TO SAVEPOINT ${savepointName}`));
      throw error;
    }
  }
}

export class DurableSqliteSession<
  TFullSchema extends Record<string, unknown>,
  TSchema extends TablesRelationalConfig,
> extends SQLiteSession<'sync', SqliteRunResult, TFullSchema, TSchema> {
  static override readonly [entityKind] = 'SubFlowDurableSqliteSession';
  private readonly logger: Logger;

  constructor(
    private readonly client: SqliteClient,
    private readonly syncDialect: SQLiteSyncDialect,
    private readonly schema: RelationalSchemaConfig<TSchema> | undefined,
    options: { logger?: Logger } = {}
  ) {
    super(syncDialect);
    this.logger = options.logger ?? new NoopLogger();
  }

  override prepareQuery<T extends DOQueryConfig>(
    query: Query,
    fields: SelectedFieldsOrdered | undefined,
    executeMethod: SQLiteExecuteMethod,
    isResponseInArrayMode: boolean,
    customResultMapper?: (rows: unknown[][]) => unknown
  ): DurableSqlitePreparedQuery<T> {
    return new DurableSqlitePreparedQuery<T>(
      this.client,
      query,
      this.logger,
      fields,
      executeMethod,
      isResponseInArrayMode,
      customResultMapper
    );
  }

  override transaction<T>(
    transaction: (tx: DurableSqliteTransaction<TFullSchema, TSchema>) => T,
    _config?: SQLiteTransactionConfig
  ): T {
    const tx = new DurableSqliteTransaction<TFullSchema, TSchema>(
      this.syncDialect,
      this,
      this.schema
    );
    return this.client.transaction(() => transaction(tx));
  }
}

export class DurableSqliteDatabase<
  TSchema extends Record<string, unknown> = Record<string, never>,
> extends BaseSQLiteDatabase<'sync', SqliteRunResult, TSchema> {
  static override readonly [entityKind] = 'SubFlowDurableSqliteDatabase';
  public $client!: SqliteClient;
}

export type AppDatabase = DurableSqliteDatabase<typeof fullSchema>;

export function createDurableDatabase<
  TSchema extends Record<string, unknown> = typeof fullSchema,
>(
  client: SqliteClient,
  config: DrizzleConfig<TSchema> = {}
): DurableSqliteDatabase<TSchema> {
  const dialect = new SQLiteSyncDialect({ casing: config.casing });
  let logger: Logger | undefined;
  if (config.logger === true) {
    logger = new DefaultLogger();
  } else if (config.logger !== false) {
    logger = config.logger;
  }

  let schemaConfig: RelationalSchemaConfig<ExtractTablesWithRelations<TSchema>> | undefined;
  if (config.schema) {
    const tablesConfig = extractTablesRelationalConfig(config.schema, createTableRelationsHelpers);
    schemaConfig = {
      fullSchema: config.schema,
      schema: tablesConfig.tables as ExtractTablesWithRelations<TSchema>,
      tableNamesMap: tablesConfig.tableNamesMap,
    };
  }

  const session = new DurableSqliteSession<TSchema, ExtractTablesWithRelations<TSchema>>(
    client,
    dialect,
    schemaConfig,
    { logger }
  );
  const db = new DurableSqliteDatabase<TSchema>('sync', dialect, session, schemaConfig);
  db.$client = client;
  return db;
}

/**
 * Executes an atomic write transaction inside Durable Object SQLite (`transactionSync`).
 */
export function runImmediateTx<T>(
  sqlite: SqliteClient,
  db: AppDatabase,
  fn: (txDb: AppDatabase) => T
): T {
  return sqlite.transaction(() => fn(db));
}
