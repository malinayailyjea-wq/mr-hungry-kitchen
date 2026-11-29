const mysql = require('mysql2');

// Create the connection to your MySQL database
const db = mysql.createConnection({
  host: 'localhost',
  user: 'root',         // Your MySQL username (default is root)
  password: '',     // Your MySQL password (leave empty '' if none)
  database: 'mrhungry_kitchen_systemdb' // Make sure this matches your MySQL database name!
});

// Connect to MySQL
db.connect((err) => {
  if (err) {
    console.error('❌ Error connecting to MySQL database:', err);
    return;
  }
  console.log('✅ Connected to MySQL database successfully!');
});

module.exports = db;