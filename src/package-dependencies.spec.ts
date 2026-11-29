import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

/**
 * The declared dependencies match what the SHIPPED code loads
 * (src without specs and without src/testing): each external import is declared in
 * dependencies or peerDependencies, and each declared dependency
 * is really imported. An extra peer dependency is a false requirement
 * to the consumer (the package manager warns about it and pulls its versions into
 * the resolution), an undeclared one is a failure at a consumer without it.
 */
const ROOT = join(__dirname, '..');
const manifest = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as {
  dependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
};

const shippedFiles = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      return entry.name === 'testing' || entry.name === 'architecture' ? [] : shippedFiles(path);
    }
    return entry.name.endsWith('.ts') && !entry.name.endsWith('.spec.ts') ? [path] : [];
  });

/** The package name of an external import (`@scope/name/sub` → `@scope/name`); relative and `node:` ones are not external. */
const packageOf = (specifier: string): string | undefined => {
  if (specifier.startsWith('.') || specifier.startsWith('node:')) {
    return undefined;
  }
  const parts = specifier.split('/');
  return specifier.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
};

describe('package dependencies', () => {
  const files = shippedFiles(join(ROOT, 'src'));
  const imported = new Map<string, string[]>();
  for (const file of files) {
    const text = readFileSync(file, 'utf8');
    for (const match of text.matchAll(/(?:^|\n)\s*(?:import|export)[^'"\n]*?from\s+'([^']+)'/g)) {
      const name = match[1] === undefined ? undefined : packageOf(match[1]);
      if (name !== undefined) {
        imported.set(name, [...(imported.get(name) ?? []), relative(ROOT, file)]);
      }
    }
  }
  const declared = new Set([
    ...Object.keys(manifest.dependencies ?? {}),
    ...Object.keys(manifest.peerDependencies ?? {}),
  ]);

  it('the sample did not degenerate: more than 60 shipped files, an external import is found', () => {
    expect(files.length).toBeGreaterThan(60);
    expect([...imported.keys()]).toContain('pg');
  });

  it('every external import is declared', () => {
    expect([...imported.keys()].filter((name) => !declared.has(name))).toEqual([]);
  });

  it('every declared dependency is imported (types too: @types/<name> when <name> is imported)', () => {
    const used = (name: string): boolean =>
      imported.has(name) || (name.startsWith('@types/') && imported.has(name.slice('@types/'.length)));
    expect([...declared].filter((name) => !used(name))).toEqual([]);
  });
});
