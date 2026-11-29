import { quoteIdent } from './quote-ident';
import type { TableRef } from './table-ref.type';

/** A table as SQL text: `"name"` or `"schema"."name"`. */
export const tableSql = (table: TableRef): string =>
  typeof table === 'string' ? quoteIdent(table) : `${quoteIdent(table.schema)}.${quoteIdent(table.name)}`;
