import { neon } from '@neondatabase/serverless';

// Use the Neon pooler URL (DATABASE_URL) for warm connections
// Re-use the same sql instance across invocations in the same warm function instance
let _sql;
export function getDb() {
  if (!_sql) _sql = neon(process.env.DATABASE_URL);
  return _sql;
}
