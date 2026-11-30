import assert from 'node:assert/strict';
import { createDb, withTx } from '../app/db.mjs';

const url = new URL(process.env.DATABASE_URL || 'about:blank');
if (!['postgres:','postgresql:'].includes(url.protocol) ||
    !['127.0.0.1','localhost','[::1]'].includes(url.hostname) || url.search ||
    !/^\/tyhr_verify_[a-f0-9]{16}$/.test(url.pathname)) {
  throw new Error('只允许验收程序持有的独立空 PostgreSQL 数据库');
}
const db = await createDb({ url: url.href });
let passed = 0;
const check = (name, condition) => { assert.ok(condition, name); passed++; console.log(`PASS ${name}`); };
try {
  const { table_count } = (await db.query(`
    SELECT count(*)::int AS table_count FROM pg_tables WHERE schemaname='public'
  `)).rows[0];
  assert.equal(table_count, 0, 'verification database must be empty');
  await db.exec(`CREATE FUNCTION app_init_session() RETURNS void LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'test initialization failure'; END $$`);
  for (let n = 0; n < 4; n++) {
    await assert.rejects(withTx(db, async () => 'must not execute'), /test initialization failure/);
    check(`first initialization failure ${n+1} returns pool connection`, db.raw.idleCount === db.raw.totalCount && db.raw.waitingCount === 0);
  }
  await db.raw.query(`CREATE OR REPLACE FUNCTION app_init_session() RETURNS void LANGUAGE plpgsql AS $$ BEGIN NULL; END $$`);
  await withTx(db, tx => tx.query('CREATE TABLE cloud_transaction_test (id integer PRIMARY KEY)'));
  await db.raw.query(`CREATE OR REPLACE FUNCTION app_init_session() RETURNS void LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'second initialization failure'; END $$`);
  await assert.rejects(withTx(db, async () => 'must not execute'), /second initialization failure/);
  check('second session init failure returns pool connection', db.raw.idleCount === db.raw.totalCount && db.raw.waitingCount === 0);
  await db.raw.query(`CREATE OR REPLACE FUNCTION app_init_session() RETURNS void LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='app_init_session permission rejected'; END $$`);
  await assert.rejects(withTx(db, async () => 'must not execute'), error => error.code === '42501');
  check('permission failure mentioning function is not swallowed', db.raw.idleCount === db.raw.totalCount);
  await db.raw.query(`CREATE OR REPLACE FUNCTION app_init_session() RETURNS void LANGUAGE plpgsql AS $$ BEGIN NULL; END $$`);
  await assert.rejects(withTx(db, async tx => { await tx.query('INSERT INTO cloud_transaction_test VALUES (1)'); throw new Error('rollback deliberate'); }), /rollback deliberate/);
  check('business failure actually rolls back row', Number((await db.query('SELECT count(*) n FROM cloud_transaction_test')).rows[0].n) === 0);
  await withTx(db, tx => tx.query('INSERT INTO cloud_transaction_test VALUES (2)'));
  check('subsequent request commits normally', Number((await db.query('SELECT count(*) n FROM cloud_transaction_test')).rows[0].n) === 1);
  check('all checked out connections returned after success', db.raw.idleCount === db.raw.totalCount && db.raw.waitingCount === 0);
} finally { await db.close(); }
console.log(`真实PostgreSQL云端连接与事务 ${passed}项通过`);
