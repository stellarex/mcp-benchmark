'use strict';

/**
 * seed.js
 * -------
 * Reads data/questions.json and upserts every record into MongoDB.
 *
 * Usage (inside the container or locally with MONGO_URI set):
 *   node src/seed.js
 */

const path = require('path');
const fs = require('fs');
const mongoose = require('mongoose');
const Question = require('./models/Question');

const MONGO_URI = process.env.MONGO_URI || 'mongodb://localhost:27017/heat_transfer_benchmark';
// In Docker: /app/src/seed.js -> /app/data/questions.json
// Locally (from server/): ../data/questions.json
const DATA_FILE = path.resolve(__dirname, '../data/questions.json');

async function main() {
  console.log(`Connecting to MongoDB at ${MONGO_URI} …`);
  await mongoose.connect(MONGO_URI);
  console.log('Connected.');

  const raw = fs.readFileSync(DATA_FILE, 'utf8');
  const questions = JSON.parse(raw);

  let inserted = 0;
  let updated = 0;

  for (const q of questions) {
    const result = await Question.findOneAndUpdate(
      { id: q.id },
      q,
      { upsert: true, new: true, setDefaultsOnInsert: true }
    );
    if (result) {
      updated++;
    } else {
      inserted++;
    }
  }

  console.log(`Seed complete: ${questions.length} questions processed (${inserted} inserted, ${updated} updated).`);
  await mongoose.disconnect();
}

main().catch((err) => {
  console.error('Seed failed:', err);
  process.exit(1);
});
