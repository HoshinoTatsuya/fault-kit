/**
 * A table: a name (looked up by `search_path`) or a schema and a name. The parts are taken as
 * quoted identifiers: `'public.t'` is a table with a dot in its name, not
 * the table `t` of the schema `public`.
 */
export type TableRef = string | { readonly schema: string; readonly name: string };
