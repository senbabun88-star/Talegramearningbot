const fs = require('fs');
const path = require('path');

let dbInstance = null;
let currentDbPath = null;

function createSqliteAdapter(filePath) {
  // Prefer built-in node:sqlite (Node 22.5+ / 26+), fallback to better-sqlite3 (Node 18/20)
  try {
    const { DatabaseSync } = require('node:sqlite');
    const raw = new DatabaseSync(filePath);
    let txDepth = 0;

    return {
      driver: 'node:sqlite',
      raw,
      exec(sql) {
        return raw.exec(sql);
      },
      prepare(sql) {
        const stmt = raw.prepare(sql);
        return {
          get(...params) {
            return stmt.get(...params);
          },
          all(...params) {
            return stmt.all(...params);
          },
          run(...params) {
            return stmt.run(...params);
          }
        };
      },
      transaction(fn) {
        return (...args) => {
          const isOuter = txDepth === 0;
          const spName = `sp_${txDepth}`;
          if (isOuter) {
            raw.exec('BEGIN IMMEDIATE');
          } else {
            raw.exec(`SAVEPOINT ${spName}`);
          }
          txDepth++;
          try {
            const result = fn(...args);
            txDepth--;
            if (isOuter) {
              raw.exec('COMMIT');
            } else {
              raw.exec(`RELEASE SAVEPOINT ${spName}`);
            }
            return result;
          } catch (err) {
            txDepth--;
            try {
              if (isOuter) {
                raw.exec('ROLLBACK');
              } else {
                raw.exec(`ROLLBACK TO SAVEPOINT ${spName}`);
                raw.exec(`RELEASE SAVEPOINT ${spName}`);
              }
            } catch (_) {
              // ignore rollback error
            }
            throw err;
          }
        };
      },
      close() {
        raw.close();
      }
    };
  } catch (err) {
    if (err.code !== 'ERR_UNKNOWN_BUILTIN_MODULE' && !String(err.message).includes('node:sqlite')) {
      throw err;
    }
    const Database = require('better-sqlite3');
    const raw = new Database(filePath);
    return {
      driver: 'better-sqlite3',
      raw,
      exec(sql) {
        return raw.exec(sql);
      },
      prepare(sql) {
        return raw.prepare(sql);
      },
      transaction(fn) {
        return raw.transaction(fn);
      },
      close() {
        raw.close();
      }
    };
  }
}

function getDefaultDbPath() {
  return path.join(__dirname, '..', 'data', 'bot.db');
}

function initDb(dbPath = getDefaultDbPath()) {
  if (dbInstance) {
    return dbInstance;
  }

  const dir = path.dirname(dbPath);
  if (dbPath !== ':memory:' && !fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }

  const adapter = createSqliteAdapter(dbPath);
  const schemaPath = path.join(__dirname, 'schema.sql');
  const schemaSql = fs.readFileSync(schemaPath, 'utf8');
  adapter.exec(schemaSql);

  dbInstance = adapter;
  currentDbPath = dbPath;
  return dbInstance;
}

function getDb() {
  if (!dbInstance) {
    return initDb();
  }
  return dbInstance;
}

function getDbPath() {
  return currentDbPath || getDefaultDbPath();
}

function closeDb() {
  if (dbInstance) {
    dbInstance.close();
    dbInstance = null;
    currentDbPath = null;
  }
}

module.exports = {
  initDb,
  getDb,
  getDbPath,
  closeDb
};
