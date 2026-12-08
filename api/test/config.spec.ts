import { mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

import { AdminEnv, loadConfig } from '../src/common/config';

const BASE = {
  DATABASE_URL: 'postgresql://jalat_map@app-db:5432/jalat_map',
  REDIS_URL: 'redis://redis:6379',
  API_KEY_PEPPER: 'p'.repeat(32),
  ADMIN_TOKEN: 't'.repeat(32)
};

describe('loadConfig', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cfg-'));
  const secret = (name: string, value: string) => {
    writeFileSync(join(dir, name), value);
    return join(dir, name);
  };

  it('reads NAME_FILE (Docker secrets), dropping the trailing newline', () => {
    const c = loadConfig(AdminEnv, { ...BASE, ADMIN_TOKEN: undefined, ADMIN_TOKEN_FILE: secret('admin', 'a'.repeat(30) + '\n') });
    expect(c.ADMIN_TOKEN).toBe('a'.repeat(30));
  });

  it('a value set directly wins over NAME_FILE', () => {
    const c = loadConfig(AdminEnv, { ...BASE, ADMIN_TOKEN_FILE: secret('admin2', 'b'.repeat(30)) });
    expect(c.ADMIN_TOKEN).toBe('t'.repeat(32));
  });

  it('a missing secret file is a startup error', () => {
    expect(() => loadConfig(AdminEnv, { ...BASE, API_KEY_PEPPER: undefined, API_KEY_PEPPER_FILE: '/nonexistent' })).toThrow(/API_KEY_PEPPER_FILE/);
  });

  it('DATABASE_PASSWORD(_FILE) is put into DATABASE_URL, URL-encoded', () => {
    const c = loadConfig(AdminEnv, { ...BASE, DATABASE_PASSWORD_FILE: secret('db', 'p@ss/w:rd\n') });
    expect(c.DATABASE_URL).toBe('postgresql://jalat_map:p%40ss%2Fw%3Ard@app-db:5432/jalat_map');
    expect(decodeURIComponent(new URL(c.DATABASE_URL).password)).toBe('p@ss/w:rd');
  });
});
