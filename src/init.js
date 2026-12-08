const { Role, DB } = require('./database/database.js');
const { validatePassword } = require('./security.js');

if (process.argv.length < 5) {
  console.log('Usage: node init.js <name> <email> <password>');
  process.exit(1);
}

const name = process.argv[2];
const email = process.argv[3];
const password = process.argv[4];
const passwordError = validatePassword(password);
if (passwordError) {
  console.log(passwordError);
  process.exit(1);
}
const user = { name, email, password, roles: [{ role: Role.Admin }] };
DB.addUser(user).then((r) => console.log('created user: ', r));
