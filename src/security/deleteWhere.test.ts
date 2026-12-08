import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const root = path.resolve(import.meta.dirname, '../..');

/** Dernier corps de chaque fonction, après les DROP, dans l’ordre des migrations. */
function latestFunctionBodies(): Map<string, string> {
  const latest = new Map<string, string>();
  const dir = path.join(root, 'supabase/migrations');
  for (const name of readdirSync(dir).filter((file) => file.endsWith('.sql')).sort()) {
    const sql = readFileSync(path.join(dir, name), 'utf8');
    const events: { index: number; kind: 'drop' | 'create'; name: string; body?: string }[] = [];
    for (const match of sql.matchAll(/drop\s+function\s+(?:if\s+exists\s+)?(?:public\.)?([a-zA-Z0-9_]+)\s*\(/gi)) {
      events.push({ index: match.index ?? 0, kind: 'drop', name: match[1].toLowerCase() });
    }
    for (const fn of findFunctions(sql)) {
      events.push({ index: fn.index, kind: 'create', name: fn.name, body: fn.body });
    }
    events.sort((a, b) => a.index - b.index);
    for (const event of events) {
      if (event.kind === 'drop') {
        latest.delete(event.name);
      } else {
        latest.set(event.name, event.body ?? '');
      }
    }
  }
  return latest;
}

function findFunctions(sql: string): { index: number; name: string; body: string }[] {
  const found: { index: number; name: string; body: string }[] = [];
  const re = /create\s+(?:or\s+replace\s+)?function\s+(?:public\.)?([a-zA-Z0-9_]+)\s*\(/gi;
  for (const match of sql.matchAll(re)) {
    const open = (match.index ?? 0) + match[0].length - 1;
    let depth = 0;
    let cursor = open;
    for (; cursor < sql.length; cursor += 1) {
      if (sql[cursor] === '(') {
        depth += 1;
      } else if (sql[cursor] === ')') {
        depth -= 1;
        if (depth === 0) {
          cursor += 1;
          break;
        }
      }
    }
    const body = /^[\s\S]*?\bas\s+\$\$([\s\S]*?)\$\$/i.exec(sql.slice(cursor));
    if (body) {
      found.push({ index: match.index ?? 0, name: match[1].toLowerCase(), body: body[1] });
    }
  }
  return found;
}

/** DELETE exécutables, hors commentaires. Un `on delete cascade` n’est pas un DELETE. */
function unqualifiedDeletes(sql: string): string[] {
  const stripped = sql.replace(/\/\*[\s\S]*?\*\//g, '').replace(/--.*$/gm, '');
  return [...stripped.matchAll(/\bdelete\s+from\s+[^;]*;/gi)]
    .map((match) => match[0].replace(/\s+/g, ' ').trim())
    .filter((statement) => !/\bwhere\b/i.test(statement));
}

function walk(dir: string, acc: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist') {
      continue;
    }
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(full, acc);
    } else if (/\.(ts|tsx|mjs|js)$/.test(entry.name)) {
      acc.push(full);
    }
  }
  return acc;
}

const FILTER = /^\s*\.\s*(eq|neq|gt|gte|lt|lte|like|ilike|is|in|contains|containedBy|overlaps|textSearch|match|filter|or|not)\s*\(/;

/** `.delete()` du client Supabase qui part sans filtre, donc sans WHERE. */
function unqualifiedClientDeletes(source: string): string[] {
  const found: string[] = [];
  for (const match of source.matchAll(/\.from\s*\([\s\S]{0,400}?\)\s*\.delete\s*\(\s*\)/g)) {
    const after = source.slice((match.index ?? 0) + match[0].length, (match.index ?? 0) + match[0].length + 120);
    if (!FILTER.test(after)) {
      found.push(match[0].replace(/\s+/g, ' '));
    }
  }
  return found;
}

describe('DELETE sans WHERE', () => {
  it('garde un WHERE sur chaque DELETE des fonctions et du SQL de migration', () => {
    const bodies = latestFunctionBodies();
    expect(bodies.get('admin_set_salon_hours')).toContain('delete from pg_temp.next_hours where true;');
    expect(bodies.get('admin_dashboard')).toContain('delete from pg_temp.dash_rows where true;');

    const bare: string[] = [];
    for (const [name, body] of bodies) {
      for (const statement of unqualifiedDeletes(body)) {
        bare.push(`${name}: ${statement}`);
      }
    }
    const dir = path.join(root, 'supabase/migrations');
    for (const name of readdirSync(dir).filter((file) => file.endsWith('.sql'))) {
      const outside = readFileSync(path.join(dir, name), 'utf8').replace(/\$\$[\s\S]*?\$\$/g, '');
      for (const statement of unqualifiedDeletes(outside)) {
        bare.push(`${name}: ${statement}`);
      }
    }
    expect(bare).toEqual([]);
  });

  it('refuse un .delete() du client sans filtre', () => {
    const bare: string[] = [];
    for (const file of [...walk(path.join(root, 'src')), ...walk(path.join(root, 'app')), ...walk(path.join(root, 'supabase/functions'))]) {
      for (const statement of unqualifiedClientDeletes(readFileSync(file, 'utf8'))) {
        bare.push(`${path.relative(root, file)}: ${statement}`);
      }
    }
    expect(bare).toEqual([]);
  });
});
