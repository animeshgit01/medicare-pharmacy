const bcrypt = require('bcryptjs');
const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync(__dirname + '/medicare.db');

const username = 'animesh';      // change this
const password = 'animesh0113';  // change this

db.prepare('UPDATE admins SET username=?, password=?')
  .run(username, bcrypt.hashSync(password, 10));
console.log('Admin login updated');