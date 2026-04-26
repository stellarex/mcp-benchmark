'use strict';

const mongoose = require('mongoose');

const answerSchema = new mongoose.Schema(
  {
    value: { type: mongoose.Schema.Types.Mixed, required: true },
    unit: { type: String, default: null },
    tolerance: { type: Number, default: null }, // relative tolerance, e.g. 0.05 = 5 %
    explanation: { type: String, default: '' },
  },
  { _id: false }
);

const questionSchema = new mongoose.Schema(
  {
    id: { type: Number, required: true, unique: true, index: true },
    example: { type: String, required: true },
    chapter: { type: Number, required: true, index: true },
    sourceFile: { type: String, required: true },
    sourceLine: { type: Number, required: true },
    topic: { type: String, required: true },
    question: { type: String, required: true },
    answerType: {
      type: String,
      required: true,
      enum: ['numerical', 'boolean'],
    },
    answer: { type: answerSchema, required: true },
    difficulty: {
      type: String,
      required: true,
      enum: ['easy', 'medium', 'hard'],
      index: true,
    },
    tags: [{ type: String }],
  },
  {
    timestamps: true,
    versionKey: false,
  }
);

module.exports = mongoose.model('Question', questionSchema);
