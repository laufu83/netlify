// db.ts
import mysql from 'mysql2/promise';

export async function getConnection() {
  return mysql.createConnection({
    host: process.env.TIDB_HOST!,
    port: Number(process.env.TIDB_PORT) || 4000,
    user: process.env.TIDB_USER!,
    password: process.env.TIDB_PASSWORD!,
    database: process.env.TIDB_DATABASE!,
    ssl: { rejectUnauthorized: false },
  });
}

/**
 * 自动管理数据库连接生命周期的封装
 * @param fn 接收连接对象的回调，内部执行查询
 * @returns 回调的返回值
 */
export async function withDb<T>(
  fn: (conn: mysql.Connection) => Promise<T>
): Promise<T> {
  const conn = await getConnection();
  try {
    return await fn(conn);
  } finally {
    await conn.end();
  }
}