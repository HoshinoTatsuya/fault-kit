/**
 * An SQL identifier in double quotes; a quote inside is doubled. An empty
 * name, NUL and longer than 63 bytes are refused: the server would silently truncate a long name to 63
 * bytes, and the holder would lock ANOTHER table with the truncated name.
 */
export const quoteIdent = (name: string): string => {
  if (name.length === 0 || name.includes('\0')) {
    throw new TypeError('an SQL identifier must be a non-empty string without NUL');
  }
  if (Buffer.byteLength(name) > 63) {
    throw new TypeError(
      `the SQL identifier is longer than 63 bytes (${Buffer.byteLength(name)}): the server would truncate it`,
    );
  }
  return `"${name.replaceAll('"', '""')}"`;
};
