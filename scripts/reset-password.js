const { initDb, closeDb } = require('../database/db');
const { setAdminPassword } = require('../admin/auth');

async function main() {
  const newPassword = process.argv[2];
  if (!newPassword) {
    console.error('Usage: npm run reset-password "NewPassword123"');
    process.exit(1);
  }

  initDb();
  try {
    await setAdminPassword(newPassword, 'cli');
    console.log('Admin password updated successfully.');
  } finally {
    closeDb();
  }
}

main().catch((err) => {
  console.error('Failed to reset password:', err.message);
  process.exit(1);
});
